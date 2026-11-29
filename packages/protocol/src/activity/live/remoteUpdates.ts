import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { PUSH_NOTIFICATION_BUNDLED_SOUND_FILES } from '../../push/pushNotificationActions.js';
import type { AttentionPreviewBehavior } from '../../account/settings/attentionDeliveryPolicy.js';
import {
  readSessionPresentationStateWorkStatusV1,
  SessionAwarenessPresentationStateV1Schema,
} from '../../sessions/awareness/presentationV1.js';

export const HAPPIER_FOCUS_LIVE_ACTIVITY_NAME = 'HappierFocusLiveActivity';

export const LIVE_ACTIVITY_CONTENT_STATE_MAX_BYTES = 4096;
export const LIVE_ACTIVITY_ALERT_TITLE_MAX_LENGTH = 120;
export const LIVE_ACTIVITY_ALERT_BODY_MAX_LENGTH = 240;

export const HAPPIER_FOCUS_LIVE_ACTIVITY_LABELS = {
  title: 'Happier',
  openLabel: 'Open',
  inboxLabel: 'Inbox',
  attentionLabel: 'Attention',
} as const;

export function createActivityLiveSessionTarget(sessionId: string, serverId?: string | null): string {
  const target = `open-session:${encodeURIComponent(sessionId)}`;
  const home = serverId?.trim();
  return home ? `${target}?serverId=${encodeURIComponent(home)}` : target;
}

export function encodeHappierFocusLiveActivityContent(content: unknown): { name: string; props: string } {
  return { name: HAPPIER_FOCUS_LIVE_ACTIVITY_NAME, props: JSON.stringify(content) };
}

export const LiveActivityRemoteTransportModeSchema = lazyZodSchema(() => z.enum([
  'hosted_happier_relay',
  'direct_apns',
  'background_wake_best_effort',
]));
export type LiveActivityRemoteTransportMode = z.infer<typeof LiveActivityRemoteTransportModeSchema>;

export const LiveActivityRemoteTargetKindSchema = lazyZodSchema(() => z.enum([
  'expo_push_token',
  'activitykit_update_token',
  'activitykit_push_to_start_token',
]));
export type LiveActivityRemoteTargetKind = z.infer<typeof LiveActivityRemoteTargetKindSchema>;

export const LiveActivityRemoteUpdateEventSchema = lazyZodSchema(() => z.enum(['update', 'end']));
export type LiveActivityRemoteUpdateEvent = z.infer<typeof LiveActivityRemoteUpdateEventSchema>;

export const HappierFocusLiveActivityAttentionStateSchema = SessionAwarenessPresentationStateV1Schema;
export type HappierFocusLiveActivityAttentionState =
  z.infer<typeof HappierFocusLiveActivityAttentionStateSchema>;

export function countLiveActivityContentBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

export function truncateLiveActivityText(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  if (maxLength <= 0) return '';
  let prefix = value.slice(0, maxLength - 1);
  if (/[\uD800-\uDBFF]$/.test(prefix)) prefix = prefix.slice(0, -1);
  return `${prefix}…`;
}

/** Fits display text to the actual transport encoding, preserving routing and action identities. */
export function fitLiveActivityContent<T extends Readonly<{
  title: string;
  subtitle: string | null;
  previewText: string | null;
  statusText: string | null;
  ask?: Readonly<{ summary: string | null }> | null;
}>>(
  state: T,
  encode: (value: T) => unknown = value => value,
): T | null {
  const bytes = (value: T) => countLiveActivityContentBytes(encode(value));
  if (bytes(state) <= LIVE_ACTIVITY_CONTENT_STATE_MAX_BYTES) return state;
  const fields = ['title', 'subtitle', 'previewText', 'statusText'] as const;
  const project = (length: number) => {
    const next = { ...state };
    for (const field of fields) {
      const value = state[field];
      if (typeof value === 'string') Object.assign(next, { [field]: truncateLiveActivityText(value, length) });
    }
    if (state.ask?.summary != null) {
      Object.assign(next, { ask: { ...state.ask, summary: truncateLiveActivityText(state.ask.summary, length) } });
    }
    return next;
  };
  let low = 0;
  let high = Math.max(state.ask?.summary?.length ?? 0, ...fields.map(field => state[field]?.length ?? 0));
  const minimum = project(low);
  if (bytes(minimum) > LIVE_ACTIVITY_CONTENT_STATE_MAX_BYTES) return null;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (bytes(project(middle)) <= LIVE_ACTIVITY_CONTENT_STATE_MAX_BYTES) low = middle;
    else high = middle - 1;
  }
  return project(low);
}

function addPayloadSizeIssue(
  value: unknown,
  ctx: z.core.$RefinementCtx,
): void {
  if (countLiveActivityContentBytes(value) <= LIVE_ACTIVITY_CONTENT_STATE_MAX_BYTES) return;

  ctx.addIssue({
    code: "custom",
    message: 'Live Activity content state exceeds the ActivityKit payload budget',
  });
}

const TimestampMsSchema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative()));

export const HappierFocusLiveActivityContentStateV1Schema = lazyZodSchema(() => z.strictObject({
    version: z.literal(1),
    generatedAt: TimestampMsSchema,
    staleAt: TimestampMsSchema,
    sessionId: z.string().check(z.trim(), z.minLength(1)),
    title: z.string(),
    subtitle: z.nullable(z.string()),
    previewText: z.nullable(z.string()),
    statusText: z.nullable(z.string()),
    attentionState: HappierFocusLiveActivityAttentionStateSchema,
    defaultTarget: z.string().check(z.trim(), z.minLength(1)),
    sessionTarget: z.string().check(z.trim(), z.minLength(1)),
    overflowCount: z.number().check(z.int(), z.nonnegative()),
    totalAttentionCount: z.number().check(z.int(), z.nonnegative()),
    allowActionButtons: z.boolean(),
    labels: z.strictObject({
      title: z.string(),
      openLabel: z.string(),
      inboxLabel: z.string(),
      attentionLabel: z.string(),
    }),
  }).check(z.superRefine(addPayloadSizeIssue)));
export type HappierFocusLiveActivityContentStateV1 =
  z.infer<typeof HappierFocusLiveActivityContentStateV1Schema>;

type LiveActivityDisplay = Pick<HappierFocusLiveActivityContentStateV1,
  'generatedAt' | 'staleAt' | 'sessionId' | 'title' | 'subtitle' | 'previewText' | 'statusText' | 'attentionState'>;
type LiveActivityContentContext = Pick<HappierFocusLiveActivityContentStateV1,
  'overflowCount' | 'totalAttentionCount' | 'allowActionButtons' | 'labels'>;

/** Assembles the render contract after the caller supplies the display facts it owns. */
export function projectHappierFocusLiveActivityContent<
  TDisplay extends LiveActivityDisplay,
  TContext extends Partial<LiveActivityContentContext>,
>(
  display: TDisplay,
  context: TContext & Readonly<{ serverId?: string | null; openInbox?: boolean }>,
) {
  const sessionTarget = createActivityLiveSessionTarget(display.sessionId, context.serverId);
  return fitLiveActivityContent({
    ...display,
    version: 1 as const,
    sessionTarget,
    defaultTarget: context.openInbox ? 'open-inbox' : sessionTarget,
    overflowCount: context.overflowCount ?? 0,
    totalAttentionCount: context.totalAttentionCount ?? 1,
    allowActionButtons: context.allowActionButtons ?? false,
    labels: { ...HAPPIER_FOCUS_LIVE_ACTIVITY_LABELS, ...context.labels },
  }, encodeHappierFocusLiveActivityContent);
}

export const LiveActivityRemoteUpdateActivityKeySchema = lazyZodSchema(() => z.strictObject({
    serverId: z.string().check(z.trim(), z.minLength(1)),
    sessionId: z.string().check(z.trim(), z.minLength(1)),
    activityName: z.literal(HAPPIER_FOCUS_LIVE_ACTIVITY_NAME),
  }));
export type LiveActivityRemoteUpdateActivityKey =
  z.infer<typeof LiveActivityRemoteUpdateActivityKeySchema>;

const LiveActivityRemoteUpdateRequestBaseV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    requestId: z.string().check(z.trim(), z.minLength(1), z.maxLength(128)),
    createdAt: TimestampMsSchema,
    transportMode: LiveActivityRemoteTransportModeSchema,
    activityKey: LiveActivityRemoteUpdateActivityKeySchema,
    snapshotFingerprint: z.string().check(z.trim(), z.minLength(1), z.maxLength(512)),
  }));

const LiveActivityInterruptiveAlertV1Schema = lazyZodSchema(() => z.strictObject({
    title: z.string().check(z.trim(), z.minLength(1), z.maxLength(LIVE_ACTIVITY_ALERT_TITLE_MAX_LENGTH)),
    body: z.string().check(z.trim(), z.minLength(1), z.maxLength(LIVE_ACTIVITY_ALERT_BODY_MAX_LENGTH)),
    sound: z.optional(z.enum([
      'default',
      ...Object.values(PUSH_NOTIFICATION_BUNDLED_SOUND_FILES).map(sound => sound.expoSoundName),
    ])),
  }));
export type LiveActivityInterruptiveAlertV1 =
  z.infer<typeof LiveActivityInterruptiveAlertV1Schema>;

const LiveActivityRemoteUpdateRequestUpdateV1Schema =
  lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(LiveActivityRemoteUpdateRequestBaseV1Schema, {
    event: z.literal('update'),
    contentState: HappierFocusLiveActivityContentStateV1Schema,
    interruptiveAlert: z.optional(LiveActivityInterruptiveAlertV1Schema),
  })));

const LiveActivityRemoteUpdateRequestEndV1Schema =
  lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(LiveActivityRemoteUpdateRequestBaseV1Schema, {
    event: z.literal('end'),
    contentState: z.optional(HappierFocusLiveActivityContentStateV1Schema),
    dismissalAt: z.optional(TimestampMsSchema),
  })));

export const LiveActivityRemoteUpdateRequestV1Schema = lazyZodSchema(() => z
  .discriminatedUnion('event', [
    LiveActivityRemoteUpdateRequestUpdateV1Schema,
    LiveActivityRemoteUpdateRequestEndV1Schema,
  ]).check(z.superRefine((request, ctx) => {
    if (!request.contentState) return;
    if (request.contentState.sessionId !== request.activityKey.sessionId) {
      ctx.addIssue({
        code: "custom",
        path: ['contentState', 'sessionId'],
        message: 'Live Activity content state session must match the activity key',
      });
    }

    if (request.contentState.staleAt <= request.createdAt) {
      ctx.addIssue({
        code: "custom",
        path: ['contentState', 'staleAt'],
        message: 'Live Activity content state must remain fresh after request creation',
      });
    }
  })));
export type LiveActivityRemoteUpdateRequestV1 =
  z.infer<typeof LiveActivityRemoteUpdateRequestV1Schema>;

/** The Home applies the registered device ceiling before any remote transport sees content. */
export function projectLiveActivityRemoteUpdateForPreview(
  request: LiveActivityRemoteUpdateRequestV1,
  ceiling: AttentionPreviewBehavior,
): LiveActivityRemoteUpdateRequestV1 {
  if (ceiling === 'include_preview' || !request.contentState) return request;
  const { contentState } = request;
  const { bucket } = readSessionPresentationStateWorkStatusV1(contentState.attentionState);
  const status = bucket === 'needs_you' ? 'A Session needs you' : bucket === 'working'
    ? 'Working' : HAPPIER_FOCUS_LIVE_ACTIVITY_LABELS.title;
  const projected = {
    ...contentState,
    title: ceiling === 'status_only' ? status : contentState.title,
    subtitle: null,
    previewText: null,
    statusText: null,
    allowActionButtons: false,
    labels: HAPPIER_FOCUS_LIVE_ACTIVITY_LABELS,
    defaultTarget: 'open-inbox',
    sessionTarget: createActivityLiveSessionTarget(request.activityKey.sessionId, request.activityKey.serverId),
  };
  if (request.event === 'end') return { ...request, contentState: projected };
  return {
    ...request,
    contentState: projected,
    ...(request.interruptiveAlert && {
      interruptiveAlert: { title: HAPPIER_FOCUS_LIVE_ACTIVITY_LABELS.title, body: status, sound: request.interruptiveAlert.sound },
    }),
  };
}
