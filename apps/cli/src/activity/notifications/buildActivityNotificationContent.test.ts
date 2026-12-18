import { describe, expect, it } from 'vitest';

import type { MachineProfileV1 } from '@happier-dev/protocol';

import { buildActivityNotificationContent } from './buildActivityNotificationContent';

const STRICT_PROFILE: MachineProfileV1 = {
  v: 1,
  privacyMode: 'strict_local_only',
  appearance: { tint: 'blue', vibrationPattern: 'short', sound: 'default' },
  requireLongPressToSend: false,
  completionQuickPrompts: ['Run tests'],
  shareMachineTelemetry: false,
};

const STANDARD_PROFILE: MachineProfileV1 = {
  ...STRICT_PROFILE,
  privacyMode: 'standard',
};

describe('buildActivityNotificationContent strict local-only', () => {
  it('replaces the session-derived title with a fixed title while keeping user-authored quick prompts', () => {
    const quickPrompts = [{ label: 'Run tests', prompt: 'Run the tests' }];
    const notification = buildActivityNotificationContent({
      topic: 'ready',
      sessionId: 'session-1',
      sessionTitle: 'Fix D:\\secret\\payments\\charge.ts',
      waitingForCommandLabel: 'Claude',
      assistantPreviewText: 'Updated src/pay/charge.ts and tests pass.',
      quickPrompts,
    }, {
      readyIncludeMessageText: true,
      machineId: 'machine-home',
      machineProfile: STRICT_PROFILE,
    });

    expect(notification.title).toBe('Session');
    expect(notification.title).not.toContain('secret');
    expect(JSON.stringify(notification)).not.toContain('secret');
    expect(JSON.stringify(notification)).not.toContain('charge.ts');
    expect(notification.body).toContain('Completed');
    expect(notification.data).toMatchObject({
      sessionId: 'session-1',
      strictLocalOnly: true,
      readyQuickPromptsV1: quickPrompts,
    });
    expect(notification.data.completionSummaryV1).toBeUndefined();
  });

  it('replaces the session title and tool details on strict permission requests', () => {
    const notification = buildActivityNotificationContent({
      topic: 'permission_request',
      sessionId: 'session-2',
      sessionTitle: 'Fix prod incident',
      agentDisplayName: 'Claude',
      requestId: 'request-1',
      toolName: 'Bash',
      toolInput: { command: 'cat /etc/passwd' },
    }, {
      readyIncludeMessageText: true,
      requestIncludeMessageText: true,
      machineId: 'machine-home',
      machineProfile: STRICT_PROFILE,
    });

    expect(notification.title).toBe('Session');
    expect(notification.body).toBe('Approval waiting');
    expect(notification.toolDetails).toBeNull();
    expect(JSON.stringify(notification)).not.toContain('prod incident');
    expect(JSON.stringify(notification)).not.toContain('passwd');
  });

  it('keeps the session title in standard mode', () => {
    const notification = buildActivityNotificationContent({
      topic: 'ready',
      sessionId: 'session-3',
      sessionTitle: 'Review branch',
      waitingForCommandLabel: 'Codex',
      assistantPreviewText: 'The branch is ready to review.',
    }, {
      readyIncludeMessageText: true,
      machineId: 'machine-work',
      machineProfile: STANDARD_PROFILE,
    });

    expect(notification.title).toBe('Review branch');
    expect(notification.data.strictLocalOnly).toBeUndefined();
  });

  it('does not leak the session title through connected-service notifications in strict mode', () => {
    const notification = buildActivityNotificationContent({
      topic: 'connected_service_credential_health',
      sessionId: 'session-4',
      sessionTitle: 'Secret customer migration',
      serviceId: 'claude',
      serviceDisplayName: 'Claude',
      profileId: 'profile-1',
      status: 'reconnect_required',
    }, {
      readyIncludeMessageText: true,
      machineProfile: STRICT_PROFILE,
    });

    expect(notification.title).toBe('Claude account needs reconnect');
    expect(JSON.stringify(notification)).not.toContain('Secret customer migration');
  });
});
