import { describe, expect, it, vi } from 'vitest';
import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor.js';
import { doesExternalActionConsumeRequesterAccountContentV1 } from './actionSpecs.js';
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } from '../reports/reportDigestActionV1.js';

describe('Board digest Action', () => {
  it('carries requester Account content for an admitted digest of a private Board', () => {
    const machineId = 'digest-machine';
    const input = { boardId: 'private-board', machineId, channels: [], discloseSnapshotToHomeForRender: true };
    const target = { kind: 'machine', machineId } as const;
    const actionId = REPORTS_BOARD_DIGEST_ACTION_ID_V1;

    expect(doesExternalActionConsumeRequesterAccountContentV1({ actionId, input, target })).toBe(true);
    expect(doesExternalActionConsumeRequesterAccountContentV1({ actionId, input: { ...input, boardId: '' }, target })).toBe(false);
  });

  it('delivers the prepared HTML and CID chart once through the canonical notification owner', async () => {
    const prepare = vi.fn(async () => ({
      artifactId: 'report-artifact',
      notification: {
        title: 'Revenue digest', message: 'Revenue digest is ready.', html: '<p>Revenue</p><img src="cid:chart">',
        attachments: [{ cid: 'chart', filename: 'chart.png', mime: 'image/png', bytesBase64: 'AQID' }],
      },
    }));
    const deliver = vi.fn(async () => ({ attemptedChannels: 1, deliveredChannels: 1 }));
    const executor = createActionExecutor({ reportsBoardDigest: prepare, notificationsNotifyMe: deliver } as unknown as ActionExecutorDeps);
    const context = {
      surface: 'agent' as const,
      authority: 'account_automation' as const,
      actionCaller: { kind: 'workflowRun' as const, runId: 'workflow-1', authorization: {
        principal: { kind: 'host' as const }, admittedPermissionCeiling: 'read-only' as const,
      } },
    };

    await expect(executor.execute(REPORTS_BOARD_DIGEST_ACTION_ID_V1 as never, { boardId: 'revenue' }, context))
      .resolves.toEqual({ ok: true, result: { artifactId: 'report-artifact', attemptedChannels: 1, deliveredChannels: 1 } });
    expect(prepare).toHaveBeenCalledOnce();
    expect(deliver).toHaveBeenCalledOnce();
    expect(deliver).toHaveBeenCalledWith(expect.objectContaining({
      html: '<p>Revenue</p><img src="cid:chart">',
      attachments: [{ cid: 'chart', filename: 'chart.png', mime: 'image/png', bytesBase64: 'AQID' }],
      open: { kind: 'workflow_run', runId: 'workflow-1' },
    }), expect.objectContaining(context), { channelsOnly: true });
  });

  it('keeps a typed render refusal out of the notification delivery path', async () => {
    const deliver = vi.fn(async () => ({ attemptedChannels: 1, deliveredChannels: 1 }));
    const executor = createActionExecutor({
      reportsBoardDigest: async () => ({ ok: false, errorCode: 'report_render_disclosure_required', error: 'report_render_disclosure_required' }),
      notificationsNotifyMe: deliver,
    } as unknown as ActionExecutorDeps);

    await expect(executor.execute(REPORTS_BOARD_DIGEST_ACTION_ID_V1 as never, { boardId: 'revenue', discloseSnapshotToHomeForRender: true }, {
      surface: 'agent', authority: 'account_automation',
      actionCaller: { kind: 'workflowRun', runId: 'workflow-1', authorization: {
        principal: { kind: 'host' }, admittedPermissionCeiling: 'read-only',
      } },
    })).resolves.toEqual({ ok: false, errorCode: 'report_render_disclosure_required', error: 'report_render_disclosure_required' });
    expect(deliver).not.toHaveBeenCalled();
  });
});
