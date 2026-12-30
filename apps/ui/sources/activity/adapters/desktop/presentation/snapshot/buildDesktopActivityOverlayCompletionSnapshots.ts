import type { SessionActivityAttention } from '@/activity/attention/activityAttentionTypes';
import type { ActivitySurfaceSessionViewModel } from '@/activity/presentation/activitySurfaceViewModels';
import { isRecentActivityCompletion } from '@/activity/attention/activityCompletionTiming';
import { t } from '@/text';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { createActivitySurfaceSessionTarget } from '@/activity/actions/activitySurfaceTargets';

import { DESKTOP_ACTIVITY_OVERLAY_TURN_COMPLETE_AUTO_DISMISS_MS } from '../../desktopActivityOverlayTiming';
import type { DesktopActivityOverlayCompletionStateSnapshot } from './desktopActivityOverlaySnapshotTypes';

export function buildDesktopActivityOverlayCompletionSnapshots(params: Readonly<{
    candidates: readonly SessionActivityAttention[];
    sessionViewModels: readonly ActivitySurfaceSessionViewModel[];
    nowMs: number;
}>): readonly DesktopActivityOverlayCompletionStateSnapshot[] {
    const candidateByAddress = new Map<string, SessionActivityAttention>();
    const uniqueCandidateBySessionId = new Map<string, SessionActivityAttention | null>();
    for (let i = 0; i < params.candidates.length; i += 1) {
        const candidate = params.candidates[i]!;
        if (candidate.address) candidateByAddress.set(sessionAddressKey(candidate.address), candidate);
        const sid = candidate.sessionId;
        if (uniqueCandidateBySessionId.has(sid)) {
            uniqueCandidateBySessionId.set(sid, null);
        } else {
            uniqueCandidateBySessionId.set(sid, candidate);
        }
    }

    const out: DesktopActivityOverlayCompletionStateSnapshot[] = [];
    for (let i = 0; i < params.sessionViewModels.length; i += 1) {
        const viewModel = params.sessionViewModels[i]!;
        const candidate = viewModel.serverId
            ? candidateByAddress.get(sessionAddressKey({
                serverId: viewModel.serverId,
                sessionId: viewModel.sessionId,
            }))
            : (uniqueCandidateBySessionId.get(viewModel.sessionId) ?? undefined);
        const completedAtMs = candidate?.lastTurnCompletedAt;
        if (!isRecentActivityCompletion(completedAtMs, params.nowMs)) continue;
        const serverId = candidate?.address?.serverId
            ?? candidate?.serverId
            ?? viewModel.serverId
            ?? null;

        out.push({
            completedAtMs,
            sessionId: viewModel.sessionId,
            serverId,
            title: viewModel.title,
            summary: t('notifications.activity.readyFallbackBody'),
            openActionIdentifier: createActivitySurfaceSessionTarget(viewModel.sessionId, serverId),
            variant: 'turn_complete' as const,
            autoDismissMs: DESKTOP_ACTIVITY_OVERLAY_TURN_COMPLETE_AUTO_DISMISS_MS,
            sticky: false,
        });
    }
    return out;
}
