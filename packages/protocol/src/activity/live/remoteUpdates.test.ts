import { describe, expect, it } from 'vitest';
import { SESSION_STATUS_LABEL_KEYS_V1 } from '../../sessions/awareness/presentationV1.js';
import { buildAgentRequestSemanticSummary } from '../agentRequestSummary.js';

import {
  countLiveActivityContentBytes,
  encodeHappierFocusLiveActivityContent,
  HappierFocusLiveActivityContentStateV1Schema,
  LIVE_ACTIVITY_CONTENT_STATE_MAX_BYTES,
  projectActivityItemPreview,
  projectExecutionRunActivityForm,
  projectHappierFocusLiveActivityContent,
  projectLocalActivityAskFacts,
  projectLocalActivityItemContent,
  projectLocalActivityItemForm,
  type LocalActivityItemDescriptor,
  type LocalActivityPresentationFacts,
} from './remoteUpdates.js';

it.each(['workflow', 'review', 'triage'])('projects only %s display fields through each ceiling', (kind) => {
  const title = `${kind} title`;
  const subtitle = `${kind} secondary line`;
  const item = { title, subtitle, body: 'PRIVATE-BODY', code: 'PRIVATE-CODE', secret: 'PRIVATE-SECRET' };
  expect(projectActivityItemPreview(item, 'status_only')).toEqual({ title: null, subtitle: null });
  expect(projectActivityItemPreview(item, 'title_only')).toEqual({ title, subtitle: null });
  expect(projectActivityItemPreview(item, 'include_preview')).toEqual({ title, subtitle });
});

it('exposes the Ask headline only when preview privacy permits the request content', () => {
  const semanticSummary = buildAgentRequestSemanticSummary({
    kind: 'permission', toolName: 'runTests', toolInput: { permission: { title: 'a test run in happier' } },
  });
  const request = { sinceMs: 950, semanticSummary };
  expect(projectLocalActivityAskFacts(request, 'include_preview', true))
    .toEqual({ askHeadline: 'Allow a test run in happier?', askSinceMs: 950, decisionsAllowed: true });
  expect(projectLocalActivityAskFacts(request, 'include_preview', false).decisionsAllowed).toBe(false);
  for (const ceiling of ['status_only', 'title_only'] as const) {
    expect(projectLocalActivityAskFacts(request, ceiling, true)).toEqual({ askSinceMs: 950, decisionsAllowed: false });
  }
});

it('projects actual Execution Run attention under its parent without inferring stalls', () => {
  const parent = { kind: 'session', id: 'session', serverId: 'home' } as const;
  const children = [{ state: 'running' }, { state: 'waiting' }, { state: 'done' }];
  const branch = projectExecutionRunActivityForm(parent, [
    { status: 'running' },
    { status: 'running', attention: { kind: 'user_action_required', requestIds: ['question'] } },
    { status: 'succeeded' },
  ]);
  const expected = { subagentCount: 3, waiting: true, children };
  expect(branch).toEqual({ parent, ...expected });
  expect(projectLocalActivityItemForm({ executionRun: branch }, 'status_only')).toEqual({ executionRun: expected });
});

it('fits dense local forms without losing progress, the held step, or the leading admitted items', () => {
  const longText = '😀"\\\n'.repeat(4096);
  const item = {
    kind: 'workflow_run', template: 'progress', openTarget: 'opaque-workflow-target',
    progress: { completed: 2, total: 300 },
    workflow: { stepNames: Array.from({ length: 300 }, () => longText), heldStepIndex: 2 },
  } satisfies LocalActivityItemDescriptor;
  const otherItems = [
    { kind: 'account_notice', glyph: 'review', form: 'needs_you' },
    ...Array.from({ length: 300 }, () => ({ kind: 'account_notice', glyph: 'triage', form: 'status' } as const)),
  ] satisfies NonNullable<LocalActivityPresentationFacts['otherItems']>;
  const fitted = projectLocalActivityItemContent({
    item, title: longText, subtitle: longText, previewText: null, statusText: longText, otherItems,
  });
  expect(fitted?.item.progress).toEqual(item.progress);
  expect(fitted?.item.workflow.heldStepIndex).toBe(2);
  expect(fitted?.otherItems[0]).toEqual(otherItems[0]);
  expect(countLiveActivityContentBytes(encodeHappierFocusLiveActivityContent(fitted))).toBeLessThanOrEqual(4096);
});

it('keeps the Triage floor within the ActivityKit budget and exposes its titles from title-only', () => {
  const queue = { outstanding: 400, partial: true, sourceLabel: 'Issues', headTitle: 'Head', tailTitles: ['Tail'] } as const;
  expect(projectLocalActivityItemForm({ triage: queue }, 'status_only').triage).toEqual({ outstanding: 400, partial: true });
  for (const ceiling of ['title_only', 'include_preview'] as const) {
    expect(projectLocalActivityItemForm({ triage: queue }, ceiling).triage).toEqual(queue);
  }

  const longText = '😀"\\\n'.repeat(4096);
  const item = { kind: 'account_notice', template: 'needs_you', openTarget: 'opaque-triage-target',
    triage: { ...queue, headTitle: longText, tailTitles: [longText, longText] },
  } satisfies LocalActivityItemDescriptor;
  const otherItems = Array.from({ length: 301 }, () => ({ kind: 'account_notice', glyph: 'triage', form: 'status' } as const));
  const fitted = projectLocalActivityItemContent({
    item, title: longText, subtitle: longText, previewText: null, statusText: longText, otherItems,
  });
  expect(fitted?.item.triage).toMatchObject({ outstanding: 400, partial: true });
  expect(fitted?.otherItems[0]).toEqual(otherItems[0]);
  expect(countLiveActivityContentBytes(encodeHappierFocusLiveActivityContent(fitted))).toBeLessThanOrEqual(4096);
});

it('preserves local activity item identity and counts within the actual ActivityKit byte limit', () => {
  const interactionTarget = 'open-activity-item:' + 'a'.repeat(64);
  const item = { kind: 'workflow_run', template: 'progress', openTarget: interactionTarget,
    sinceMs: Number.MAX_SAFE_INTEGER,
    progress: { completed: Number.MAX_SAFE_INTEGER - 1, total: Number.MAX_SAFE_INTEGER },
    workflow: { stepNames: ['Test', 'Deploy'], currentStepIndex: 1, heldStepIndex: 1 },
  } satisfies LocalActivityItemDescriptor;
  const forms = {
    askSinceMs: 1_762_000_000_000,
    decisionsAllowed: false,
    otherItems: [{ kind: 'account_notice', glyph: 'review', form: 'needs_you' }],
  } satisfies LocalActivityPresentationFacts;
  const longText = '😀"\\\n'.repeat(4096);
  const content = {
    ...createContentState({ sessionId: null, defaultTarget: interactionTarget, sessionTarget: interactionTarget }),
    ...forms, item, title: longText, subtitle: longText, previewText: null, statusText: longText,
  };
  const fitted = projectLocalActivityItemContent(content);
  expect(fitted).not.toBeNull();
  expect(fitted?.item).toEqual(item);
  expect(fitted?.otherItems).toEqual(forms.otherItems);
  expect(fitted?.title.endsWith('…')).toBe(true);
  expect(countLiveActivityContentBytes(encodeHappierFocusLiveActivityContent(fitted))).toBeLessThanOrEqual(LIVE_ACTIVITY_CONTENT_STATE_MAX_BYTES);
});

async function loadRemoteUpdatesModule() {
  return import('./remoteUpdates.js').catch(() => null);
}

function createContentState(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    generatedAt: 1_762_000_000_000,
    staleAt: 1_762_001_800_000,
    sessionId: 'session-1',
    title: 'Review branch',
    subtitle: 'happier/dev',
    previewText: 'Ready for approval',
    statusText: 'Permission required',
    attentionState: 'permission_required',
    defaultTarget: 'happier://activity/inbox',
    sessionTarget: 'happier://session/session-1',
    overflowCount: 0,
    totalAttentionCount: 1,
    allowActionButtons: true,
    labels: {
      title: 'Happier',
      openLabel: 'Open',
      inboxLabel: 'Inbox',
      attentionLabel: 'Attention',
    },
    ...overrides,
  };
}

function createRemoteUpdateRequest(overrides: Record<string, unknown> = {}) {
  return {
    v: 1,
    requestId: 'request-1',
    createdAt: 1_762_000_000_000,
    transportMode: 'hosted_happier_relay',
    activityKey: {
      serverId: 'server-1',
      sessionId: 'session-1',
      activityName: 'HappierFocusLiveActivity',
    },
    event: 'update',
    snapshotFingerprint: 'snapshot-fingerprint-1',
    contentState: createContentState(),
    ...overrides,
  };
}

describe('Live Activity remote update protocol', () => {
  it('keeps the owner question word when the status-only ceiling removes the ask', () => {
    const snapshot = projectHappierFocusLiveActivityContent({
      generatedAt: 1_762_000_000_000,
      staleAt: 1_762_001_800_000,
      sessionId: 'session-1',
      title: 'private title',
      subtitle: 'private subtitle',
      previewText: 'private question',
      statusText: null,
      attentionState: 'action_required',
    }, { serverId: 'server-1', previewCeiling: 'status_only', question: true });
    expect(HappierFocusLiveActivityContentStateV1Schema.parse(snapshot)).toMatchObject({
      ask: null, statusLabelKey: SESSION_STATUS_LABEL_KEYS_V1.question, titleKey: 'liveActivity.state',
    });
    expect(JSON.stringify(snapshot)).not.toContain('private');
    expect(HappierFocusLiveActivityContentStateV1Schema.safeParse({
      ...snapshot, statusLabelKey: 'private question',
    }).success).toBe(false);
  });

  it('accepts the canonical Session presentation states without collapsing failure or stopped work', async () => {
    const remoteUpdates = await loadRemoteUpdatesModule();
    expect(remoteUpdates).not.toBeNull();
    if (!remoteUpdates) return;
    for (const attentionState of ['failed', 'stopped', 'usage_limited', 'finished_unseen', 'mentioned', 'waiting', 'pending_input']) {
      expect(remoteUpdates.HappierFocusLiveActivityContentStateV1Schema.safeParse(createContentState({ attentionState })).success)
        .toBe(true);
    }
  });
  it('accepts versioned update and end requests for the Happier Focus Live Activity only', async () => {
    const remoteUpdates = await loadRemoteUpdatesModule();
    expect(remoteUpdates).not.toBeNull();
    if (!remoteUpdates) return;

    expect(remoteUpdates.LiveActivityRemoteUpdateRequestV1Schema.safeParse(
      createRemoteUpdateRequest(),
    ).success).toBe(true);

    expect(remoteUpdates.LiveActivityRemoteUpdateRequestV1Schema.safeParse(
      createRemoteUpdateRequest({
        event: 'end',
        dismissalAt: 1_762_000_300_000,
      }),
    ).success).toBe(true);

    expect(remoteUpdates.LiveActivityRemoteUpdateRequestV1Schema.safeParse(
      createRemoteUpdateRequest({
        activityKey: {
          serverId: 'server-1',
          sessionId: 'session-1',
          activityName: 'OtherLiveActivity',
        },
      }),
    ).success).toBe(false);
  });

  it('keeps Expo push tokens separate from ActivityKit and hosted relay targets', async () => {
    const remoteUpdates = await loadRemoteUpdatesModule();
    expect(remoteUpdates).not.toBeNull();
    if (!remoteUpdates) return;

    expect(remoteUpdates.LiveActivityRemoteTargetKindSchema.parse('expo_push_token')).toBe('expo_push_token');
    expect(remoteUpdates.LiveActivityRemoteTargetKindSchema.parse('activitykit_update_token'))
      .toBe('activitykit_update_token');
    expect(remoteUpdates.LiveActivityRemoteTargetKindSchema.parse('activitykit_push_to_start_token'))
      .toBe('activitykit_push_to_start_token');
    expect(remoteUpdates.LiveActivityRemoteTargetKindSchema.safeParse('hosted_happier_relay_target').success)
      .toBe(false);
    expect(remoteUpdates.LiveActivityRemoteTargetKindSchema.safeParse('ExponentPushToken[abc]').success)
      .toBe(false);
  });

  it('rejects push-to-start and broadcast-channel events from the Phase 9.5 update path', async () => {
    const remoteUpdates = await loadRemoteUpdatesModule();
    expect(remoteUpdates).not.toBeNull();
    if (!remoteUpdates) return;

    expect(remoteUpdates.LiveActivityRemoteUpdateRequestV1Schema.safeParse(
      createRemoteUpdateRequest({ event: 'start' }),
    ).success).toBe(false);
    expect(remoteUpdates.LiveActivityRemoteUpdateRequestV1Schema.safeParse(
      createRemoteUpdateRequest({ event: 'push_to_start' }),
    ).success).toBe(false);
    expect(remoteUpdates.LiveActivityRemoteUpdateRequestV1Schema.safeParse(
      createRemoteUpdateRequest({ event: 'broadcast_channel' }),
    ).success).toBe(false);
  });

  it('rejects content states that exceed the ActivityKit payload budget', async () => {
    const remoteUpdates = await loadRemoteUpdatesModule();
    expect(remoteUpdates).not.toBeNull();
    if (!remoteUpdates) return;

    expect(remoteUpdates.HappierFocusLiveActivityContentStateV1Schema.safeParse(
      createContentState({ previewText: 'x'.repeat(5_000) }),
    ).success).toBe(false);
  });

  it('accepts maximum-content fixtures only while the encoded content state stays within 4 KB', async () => {
    const remoteUpdates = await loadRemoteUpdatesModule();
    expect(remoteUpdates).not.toBeNull();
    if (!remoteUpdates) return;

    const base = createContentState({
      title: 'T'.repeat(512),
      subtitle: 'S'.repeat(512),
      previewText: 'P'.repeat(512),
      statusText: 'A'.repeat(512),
      labels: {
        title: 'H'.repeat(128),
        openLabel: 'O'.repeat(128),
        inboxLabel: 'I'.repeat(128),
        attentionLabel: 'N'.repeat(128),
      },
    });
    const encodedBytes = new TextEncoder().encode(JSON.stringify(base)).byteLength;

    expect(encodedBytes).toBeLessThanOrEqual(remoteUpdates.LIVE_ACTIVITY_CONTENT_STATE_MAX_BYTES);
    expect(remoteUpdates.HappierFocusLiveActivityContentStateV1Schema.safeParse(base).success).toBe(true);
  });

  it('keeps interruptive alert intent versioned and rejects raw APNs alert fields', async () => {
    const remoteUpdates = await loadRemoteUpdatesModule();
    expect(remoteUpdates).not.toBeNull();
    if (!remoteUpdates) return;

    expect(remoteUpdates.LiveActivityRemoteUpdateRequestV1Schema.safeParse(
      createRemoteUpdateRequest({
        interruptiveAlert: {
          title: 'Approval needed',
          body: 'Open Happier to review the request.',
          sound: 'happier_urgent.wav',
        },
      }),
    ).success).toBe(true);

    expect(remoteUpdates.LiveActivityRemoteUpdateRequestV1Schema.safeParse(
      createRemoteUpdateRequest({
        alert: {
          title: 'Raw APNs alert should not be accepted',
          body: 'No',
        },
      }),
    ).success).toBe(false);
  });

  it('rejects request content whose session does not match the activity key', async () => {
    const remoteUpdates = await loadRemoteUpdatesModule();
    expect(remoteUpdates).not.toBeNull();
    if (!remoteUpdates) return;

    expect(remoteUpdates.LiveActivityRemoteUpdateRequestV1Schema.safeParse(
      createRemoteUpdateRequest({
        contentState: createContentState({ sessionId: 'different-session' }),
      }),
    ).success).toBe(false);
  });

  it('rejects update content that is already stale at request creation', async () => {
    const remoteUpdates = await loadRemoteUpdatesModule();
    expect(remoteUpdates).not.toBeNull();
    if (!remoteUpdates) return;

    expect(remoteUpdates.LiveActivityRemoteUpdateRequestV1Schema.safeParse(
      createRemoteUpdateRequest({
        createdAt: 1_762_000_000_000,
        contentState: createContentState({
          generatedAt: 1_761_999_999_000,
          staleAt: 1_762_000_000_000,
        }),
      }),
    ).success).toBe(false);
  });
});
