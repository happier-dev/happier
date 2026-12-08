import {
    HAPPIER_FOCUS_LIVE_ACTIVITY_NAME,
    HappierFocusLiveActivityContentStateV1Schema,
} from '@happier-dev/protocol/activity/live/remoteUpdates';
import { z } from 'zod/mini';

import type { LiveActivitySnapshot } from '../liveActivities/buildLiveActivitySnapshots';
import {
    buildLiveActivityInstanceKey,
    type LiveActivityIdentity,
} from '../liveActivities/liveActivityIdentity';
import { resolveLiveActivityRelevanceScore, resolveLiveActivityUpdateBudget } from '../liveActivities/resolveLiveActivityUpdateBudget';

const BackgroundWakeActivityKeySchema = z.strictObject({
    serverId: z.string().check(z.trim(), z.minLength(1)),
    sessionId: z.string().check(z.trim(), z.minLength(1)),
    activityName: z.literal(HAPPIER_FOCUS_LIVE_ACTIVITY_NAME),
});

const BackgroundWakePayloadSchema = z.strictObject({
    type: z.literal('happier.liveActivityRemoteUpdate.v1'),
    v: z.literal(1),
    requestId: z.string().check(z.trim(), z.minLength(1)),
    createdAt: z.number().check(z.int(), z.nonnegative()),
    event: z.enum(['update', 'end']),
    activityKey: BackgroundWakeActivityKeySchema,
    snapshotFingerprint: z.string().check(z.trim(), z.minLength(1)),
    contentState: z.optional(z.nullable(HappierFocusLiveActivityContentStateV1Schema)),
}).check(z.superRefine((payload, ctx) => {
    if (payload.contentState && payload.contentState.sessionId !== payload.activityKey.sessionId) {
        ctx.addIssue({ code: "custom", path: ['contentState', 'sessionId'], message: 'Live Activity Session must match its activity key' });
    }
    if (payload.event !== 'update') return;
    if (payload.contentState !== null && payload.contentState !== undefined) return;
    ctx.addIssue({
        code: "custom",
        path: ['contentState'],
        message: 'Background wake update payload requires content state',
    });
}));

export type LiveActivityBackgroundWakeCurrentState = Readonly<{
    activityInstanceKey: string;
    generatedAt: number;
    snapshotFingerprint: string;
}> | null;

export type LiveActivityBackgroundWakeApplicationResult =
    | Readonly<{ action: 'apply_update'; snapshot: LiveActivitySnapshot; snapshotFingerprint: string }>
    | Readonly<{ action: 'apply_end'; activityInstanceKey: string }>
    | Readonly<{
        action: 'ignore';
        reason:
            | 'invalid_payload'
            | 'same_fingerprint'
            | 'older_than_current'
            | 'activity_mismatch';
    }>;

export function resolveLiveActivityBackgroundWakePayloadActivityInstanceKey(payload: unknown): string | null {
    const parsed = BackgroundWakePayloadSchema.safeParse(payload);
    if (!parsed.success) {
        return null;
    }

    return buildLiveActivityInstanceKey(buildIdentity(parsed.data.activityKey));
}

function buildIdentity(activityKey: z.infer<typeof BackgroundWakeActivityKeySchema>): LiveActivityIdentity {
    return {
        serverId: activityKey.serverId,
        sessionId: activityKey.sessionId,
        activityName: activityKey.activityName,
    };
}

function buildSnapshot(
    payload: z.infer<typeof BackgroundWakePayloadSchema> & Readonly<{
        event: 'update';
        contentState: NonNullable<z.infer<typeof BackgroundWakePayloadSchema>['contentState']>;
    }>,
): LiveActivitySnapshot {
    const identity = buildIdentity(payload.activityKey);
    const updateBudget = resolveLiveActivityUpdateBudget({
        attentionState: payload.contentState.attentionState,
        runtimeVisibility: 'background_or_locked',
    });
    const snapshot = {
        ...payload.contentState,
        serverId: identity.serverId,
        activityName: identity.activityName,
        activityInstanceKey: buildLiveActivityInstanceKey(identity),
        presentationTemplate: updateBudget.template,
        apnsPriority: updateBudget.apnsPriority,
        relevanceScore: 0,
    } satisfies Omit<LiveActivitySnapshot, 'relevanceScore'> & Readonly<{ relevanceScore: number }>;

    return {
        ...snapshot,
        relevanceScore: resolveLiveActivityRelevanceScore(snapshot.attentionState),
    };
}

export function resolveLiveActivityBackgroundWakePayloadApplication(params: Readonly<{
    payload: unknown;
    current: LiveActivityBackgroundWakeCurrentState;
}>): LiveActivityBackgroundWakeApplicationResult {
    const parsed = BackgroundWakePayloadSchema.safeParse(params.payload);
    if (!parsed.success) {
        return { action: 'ignore', reason: 'invalid_payload' };
    }

    const identity = buildIdentity(parsed.data.activityKey);
    const activityInstanceKey = buildLiveActivityInstanceKey(identity);
    const current = params.current;
    if (current && current.activityInstanceKey !== activityInstanceKey) {
        return { action: 'ignore', reason: 'activity_mismatch' };
    }
    if (current && current.snapshotFingerprint === parsed.data.snapshotFingerprint) {
        return { action: 'ignore', reason: 'same_fingerprint' };
    }

    if (parsed.data.event === 'end') {
        if (current && current.generatedAt > parsed.data.createdAt) {
            return { action: 'ignore', reason: 'older_than_current' };
        }
        return { action: 'apply_end', activityInstanceKey };
    }

    const contentState = parsed.data.contentState;
    if (!contentState) {
        return { action: 'ignore', reason: 'invalid_payload' };
    }
    if (current && current.generatedAt > contentState.generatedAt) {
        return { action: 'ignore', reason: 'older_than_current' };
    }

    return {
        action: 'apply_update',
        snapshot: buildSnapshot({
            ...parsed.data,
            event: 'update',
            contentState,
        }),
        snapshotFingerprint: parsed.data.snapshotFingerprint,
    };
}
