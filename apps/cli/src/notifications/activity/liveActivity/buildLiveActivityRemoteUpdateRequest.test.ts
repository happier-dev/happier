import { describe, expect, it } from 'vitest';
import {
  accountSettingsParse,
  LIVE_ACTIVITY_CONTENT_STATE_MAX_BYTES,
  LiveActivityRemoteUpdateRequestV1Schema,
  resolveAttentionDeliveryPolicyDecision,
} from '@happier-dev/protocol';
import { buildLiveActivityRemoteUpdateRequest } from './buildLiveActivityRemoteUpdateRequest';
import { projectHappierFocusLiveActivityContent, projectLiveActivityAsk, projectLiveActivityRemoteUpdateForPreview } from '@happier-dev/protocol/activity/live/remoteUpdates';
import type { NativePermissionChoicesV1 } from '@happier-dev/protocol/sessions/permissions/nativeChoicesV1';

describe('Live Activity request content budget', () => {
  it('replaces an ask with the same content the phone projects from the same facts', () => {
    const nowMs = Date.parse('2026-05-04T12:00:00.000Z');
    const policy = accountSettingsParse({ attentionDeliveryPolicyV1: {
      channels: { live_activity: { events: { permission_request: { previewBehavior: 'include_preview' } } } },
      liveActivityRemoteUpdates: { enabled: true, preferredMode: 'direct_apns' },
    } }).attentionDeliveryPolicyV1;
    const decision = resolveAttentionDeliveryPolicyDecision({ policy, channel: 'live_activity', event: 'permission_request', now: new Date(nowMs) });
    const nativeChoices = { requirementId: 'requirement', source: 'session', choices: [
      { id: 'refuse', label: 'Use localized refusal', decision: 'denied', scope: 'once', response: { approved: false } },
      { id: 'allow-once', label: 'Use localized grant', decision: 'approved', scope: 'once', response: { approved: true } },
      { id: 'lasting', label: 'Never on a compact surface', decision: 'approved_for_session', scope: 'session', response: { approved: true } },
    ] } as const satisfies NativePermissionChoicesV1;
    const request = buildLiveActivityRemoteUpdateRequest({
      decision, nowMs, serverId: 'home',
      event: {
        topic: 'permission_request', sessionId: 'one', sessionTitle: 'Review', requestId: 'ask', toolName: 'Bash',
        toolDetails: 'echo hello', liveActivityRequest: {
          sinceMs: nowMs - 100, turnStartedAtMs: nowMs - 200, nativeChoices, toolInput: { command: 'echo hello' },
        },
      },
    });
    expect(request?.event).toBe('update');
    if (request?.event !== 'update') throw new Error('Expected an update');
    const local = projectHappierFocusLiveActivityContent({
      generatedAt: nowMs, staleAt: Date.parse(decision.liveActivityRemoteBehavior?.staleAt ?? ''),
      sessionId: 'one', title: 'Review', subtitle: 'Bash', previewText: 'echo hello', statusText: null,
      attentionState: 'permission_required', work: { bucket: 'needs_you', tone: 'attention' }, turnStartedAtMs: nowMs - 200,
      ask: projectLiveActivityAsk({
        sessionId: 'one', serverId: 'home', kind: 'permission', requestId: 'ask', sinceMs: nowMs - 100,
        tool: { name: 'Bash', input: { command: 'echo hello' } }, permissionChoices: nativeChoices.choices,
      }),
      pendingAction: { phase: 'sending' },
    }, { serverId: 'home', overflowCount: 2, totalAttentionCount: 3, allowActionButtons: true });
    expect(local).not.toBeNull();
    const { overflowCount: _overflow, totalAttentionCount: _total, pendingAction: _pending, ...comparable } = local!;
    expect(request.contentState).toEqual({ ...comparable, overflowCount: null, totalAttentionCount: null });
    expect(request.contentState.ask?.choices).toMatchObject([
      { id: 'allow-once', kind: 'approve', labelKey: 'liveActivity.allowOnce', primary: true },
      { id: 'refuse', kind: 'deny', labelKey: 'liveActivity.deny', primary: false },
    ]);
    expect(request.contentState.ask?.summary).toBe('echo hello');
    const localStatus = projectHappierFocusLiveActivityContent({
      generatedAt: nowMs, staleAt: request.contentState.staleAt,
      sessionId: 'one', title: 'Review', subtitle: 'Bash', previewText: 'echo hello', statusText: null,
      attentionState: 'permission_required', turnStartedAtMs: nowMs - 200,
      ask: request.contentState.ask,
    }, { serverId: 'home', allowActionButtons: true, previewCeiling: 'status_only' });
    expect(localStatus).toMatchObject({
      title: '', titleKey: 'liveActivity.state', ask: null, subtitle: null, previewText: null, allowActionButtons: false,
      defaultTarget: localStatus?.sessionTarget,
    });
    expect(projectLiveActivityRemoteUpdateForPreview(request, 'status_only').contentState).toEqual(localStatus);
    expect(projectHappierFocusLiveActivityContent({
      ...request.contentState,
    }, { serverId: 'home', previewCeiling: 'status_only', contextSubtitle: 'Home · Assigned to you' }))
      .toMatchObject({ ...localStatus, subtitle: 'Home · Assigned to you' });
    const cleared = buildLiveActivityRemoteUpdateRequest({
      decision, nowMs, serverId: 'home',
      event: {
        topic: 'permission_request', sessionId: 'one', sessionTitle: 'Review', requestId: 'ask', toolName: 'Bash',
        liveActivityRequest: { cleared: true, turnStartedAtMs: nowMs - 200 },
      },
    });
    expect(cleared?.activityKey).toEqual(request.activityKey);
    expect(cleared).not.toHaveProperty('interruptiveAlert');
    expect(cleared?.contentState).toMatchObject({
      work: { bucket: 'working', tone: 'neutral' }, ask: null, turnStartedAtMs: nowMs - 200,
      overflowCount: null, totalAttentionCount: null, allowActionButtons: false,
    });
    expect(cleared?.contentState).not.toHaveProperty('pendingAction');
  });
  it.each([['local/personal', 'happier_urgent.wav'], ['chime', 'happier_chime.wav']])(
    'carries the push sound for %s in the ActivityKit alert',
    (soundId, expectedSound) => {
      const now = new Date('2026-05-04T12:00:00.000Z');
      const policy = accountSettingsParse({ attentionDeliveryPolicyV1: {
        sounds: { eventSoundIds: { permission_request: soundId } },
        liveActivityRemoteUpdates: { enabled: true, preferredMode: 'direct_apns' },
      } }).attentionDeliveryPolicyV1;
      const request = buildLiveActivityRemoteUpdateRequest({
        decision: resolveAttentionDeliveryPolicyDecision({ policy, channel: 'live_activity', event: 'permission_request', now }),
        nowMs: now.getTime(), serverId: 'server-a',
        event: { topic: 'permission_request', sessionId: 'session-1', requestId: 'permission-1', toolName: 'Bash' },
      });
      expect(LiveActivityRemoteUpdateRequestV1Schema.safeParse(request).success).toBe(true);
      expect(request).toMatchObject({ interruptiveAlert: { sound: expectedSound } });
    },
  );
  it('masks keys in a finished answer and in a request as the ordinary notification does', () => {
    const nowMs = Date.parse('2026-05-04T12:00:00.000Z');
    const token = ['ghp', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('_');
    const events = { ready: { previewBehavior: 'include_preview' }, permission_request: { previewBehavior: 'include_preview' } } as const;
    const policy = accountSettingsParse({ attentionDeliveryPolicyV1: {
      channels: { live_activity: { events } },
      liveActivityRemoteUpdates: { enabled: true, preferredMode: 'direct_apns' },
    } }).attentionDeliveryPolicyV1;
    const build = (event: Parameters<typeof buildLiveActivityRemoteUpdateRequest>[0]['event'], kind: 'ready' | 'permission_request') =>
      buildLiveActivityRemoteUpdateRequest({
        decision: resolveAttentionDeliveryPolicyDecision({ policy, channel: 'live_activity', event: kind, now: new Date(nowMs) }),
        nowMs, serverId: 'home', event,
      });
    const finished = build({ topic: 'ready', sessionId: 'one', sessionTitle: 'Review', waitingForCommandLabel: 'Agent',
      assistantPreviewText: `The new key is ${token} and works` }, 'ready');
    const asked = build({ topic: 'permission_request', sessionId: 'one', sessionTitle: 'Review', requestId: 'ask', toolName: 'Bash',
      liveActivityRequest: { sinceMs: nowMs, turnStartedAtMs: null, toolInput: { command: `curl -H "Authorization: Bearer ${token}" example.test` } } }, 'permission_request');
    expect(finished?.contentState?.previewText).toMatch(/^The new key is .*redacted.* and works$/i);
    expect(asked?.contentState?.ask?.summary).toMatch(/^curl .*redacted/i);
    expect(JSON.stringify([finished, asked])).not.toContain(token);
  });
  it('does not turn machine alert or recovery notices into Session Live Activities', () => {
    const nowMs = Date.parse('2026-05-04T12:00:00.000Z');
    const policy = accountSettingsParse({ attentionDeliveryPolicyV1: {
      liveActivityRemoteUpdates: { enabled: true, preferredMode: 'direct_apns' },
    } }).attentionDeliveryPolicyV1;
    const decision = resolveAttentionDeliveryPolicyDecision({ policy, channel: 'live_activity', event: 'permission_request', now: new Date(nowMs) });
    expect(decision.delivery).not.toBe('suppress');
    expect(decision.liveActivityRemoteBehavior).toMatchObject({ mode: 'direct_apns', freshness: 'fresh' });
    for (const phase of ['started', 'recovered'] as const) {
      expect(buildLiveActivityRemoteUpdateRequest({ decision, nowMs, serverId: 'server-a',
        event: { topic: 'resource_limit', kind: 'memory_pressure', phase, machineId: 'machine-1',
          at: nowMs, since: nowMs - 120_000, guardEnabled: false,
          evidence: { level: 'elevated', sustainMs: 120_000 } },
      })).toBeNull();
    }
  });
  it('preserves a routable update for long Unicode request previews and alert text', () => {
    const nowMs = Date.parse('2026-05-04T12:00:00.000Z');
    const policy = accountSettingsParse({ attentionDeliveryPolicyV1: {
      channels: { live_activity: { events: { permission_request: { previewBehavior: 'include_preview' } } } },
      liveActivityRemoteUpdates: { enabled: true, preferredMode: 'direct_apns' },
    } }).attentionDeliveryPolicyV1;
    const request = buildLiveActivityRemoteUpdateRequest({
      decision: resolveAttentionDeliveryPolicyDecision({ policy, channel: 'live_activity', event: 'permission_request', now: new Date(nowMs) }),
      nowMs, serverId: 'server-a', requestId: 'notification-1',
      event: { topic: 'permission_request', sessionId: 'session-1', requestId: 'permission-1',
        sessionTitle: '项目🚀'.repeat(100), toolName: 'Bash', toolInput: { command: 'echo ' + '🚀"\\'.repeat(3000) } },
    });
    expect(request).not.toBeNull();
    expect(LiveActivityRemoteUpdateRequestV1Schema.safeParse(request).success).toBe(true);
    expect(request?.activityKey).toMatchObject({ serverId: 'server-a', sessionId: 'session-1' });
    expect(request?.contentState?.sessionTarget).toContain('session-1');
    expect(Buffer.byteLength(JSON.stringify(request?.contentState), 'utf8')).toBeLessThanOrEqual(LIVE_ACTIVITY_CONTENT_STATE_MAX_BYTES);
    expect(request?.contentState?.previewText).toContain('echo');
    expect(request?.contentState?.previewText).toContain('…');
    if (request?.event === 'update') {
      expect(request.interruptiveAlert?.title.length).toBeLessThanOrEqual(120);
      expect(request.interruptiveAlert?.body.length).toBeLessThanOrEqual(240);
    }
  });
});
