import { describe, expect, it, vi } from 'vitest';

import { captureConsoleJsonOutput, captureConsoleText } from '@/testkit/logger/captureOutput';

import { tryHandleApprovalRequestCreated } from './tryHandleApprovalRequestCreated';

describe('CLI deferred approval output', () => {
  it('shows the pending receipt before the user decides a Session action', async () => {
    const output = captureConsoleText();
    try {
      const params = {
        envelopeKind: 'session_board_layout_update', json: false,
        result: { kind: 'approval_request_created', artifactId: 'approval-layout' },
      };
      expect(await tryHandleApprovalRequestCreated(params)).toBe(true);
    } finally {
      output.restore();
    }
    expect(output.text()).toContain('approval requested: approval-layout');
    // The command returns here, so the person has to learn where their yes is awaited.
    expect(output.text()).toContain('Inbox');
    expect(output.text()).not.toMatch(/standalone CLI/i);
  });

  it('keeps the pending rollback JSON receipt without claiming that the CLI cannot execute it', async () => {
    const output = captureConsoleJsonOutput();
    // Vitest intercepts console.error before process.stderr.write.
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const pending = { kind: 'approval_request_created', artifactId: 'approval-rollback' };
    try {
      await tryHandleApprovalRequestCreated({ envelopeKind: 'actions_invoke', json: true,
        result: pending });
      expect(output.json()).toEqual({ v: 1, ok: true, kind: 'actions_invoke', data: pending });
      expect(stderr).not.toHaveBeenCalled();
    } finally {
      stderr.mockRestore();
      output.restore();
    }
  });
});
