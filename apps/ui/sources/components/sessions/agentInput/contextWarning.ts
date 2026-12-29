import { resolveUsageTone } from '@/components/instrument/gauge/gaugeMath';
import type { Theme } from '@/theme';
import { t } from '@/text';
import {
    computeContextPercentUsed,
    type SessionContextUsageSnapshotV1,
} from '@happier-dev/protocol/usage/contextUsage';

export function getContextWarning({
    contextSize,
    contextWindowTokens,
    contextSnapshot,
    baselineTokens = null,
    contextSnapshotStale = false,
    alwaysShow = false,
    theme,
}: {
    contextSize: number;
    contextWindowTokens: number | null;
    contextSnapshot?: SessionContextUsageSnapshotV1;
    baselineTokens?: number | null;
    contextSnapshotStale?: boolean;
    alwaysShow?: boolean;
    theme: Pick<Theme, 'colors'>;
}) {
    if (contextSnapshotStale || typeof contextWindowTokens !== 'number' || !Number.isFinite(contextWindowTokens) || contextWindowTokens <= 0) {
        return null;
    }

    const safeContextSize = Number.isFinite(contextSize) && contextSize >= 0 ? contextSize : 0;
    const percentageUsed = computeContextPercentUsed(contextSnapshot
        ? { ...contextSnapshot, windowTokens: contextWindowTokens }
        : {
            v: 1,
            modelId: null,
            usedTokens: safeContextSize,
            windowTokens: contextWindowTokens,
            totalProcessedTokens: null,
            baselineTokens,
            isAutoCompactEnabled: null,
            categories: null,
            observedAtMs: 0,
            source: 'derived_estimate',
        });
    if (percentageUsed === null) return null;
    const percentageRemaining = Math.max(0, Math.min(100, 100 - percentageUsed));

    const tone = resolveUsageTone(percentageUsed);
    if (tone === 'danger') {
        return { text: t('agentInput.context.remaining', { percent: Math.round(percentageRemaining) }), color: theme.colors.state.danger.textForeground };
    } else if (tone === 'warn') {
        return { text: t('agentInput.context.remaining', { percent: Math.round(percentageRemaining) }), color: theme.colors.state.warning.textForeground };
    } else if (alwaysShow) {
        // Show context remaining in neutral color when not near limit
        return { text: t('agentInput.context.remaining', { percent: Math.round(percentageRemaining) }), color: theme.colors.state.neutral.textForeground };
    }
    return null; // No display needed
}
