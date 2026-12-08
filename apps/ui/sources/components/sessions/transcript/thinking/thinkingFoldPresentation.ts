import type { TranscriptDensity } from '@/sync/domains/settings/transcriptDensity';
import { formatTranscriptNavigationDuration } from '@/components/sessions/transcript/navigation/transcriptNavigationTimeFormat';
import { t } from '@/text';

/** The thought's own timestamps: when its source row began and when it was last written. */
type ThoughtTimestamps = Readonly<{ createdAt: number; sourceCreatedAt?: number; sourceUpdatedAt?: number }>;

/**
 * The label that leads a folded thought's one line; its summary always follows on the same line (#996: "Thinking
 * should show a summary, and only open on tap"). In Compact a settled thought is led by how long it took ("Thought
 * for 9s") from its own row's timestamps. While it still streams, when its duration is unknown, and in Full, it
 * reads as shipped: "Thinking".
 */
export function resolveThinkingFoldPresentation(input: Readonly<{
    density: TranscriptDensity;
    streaming: boolean;
    message: ThoughtTimestamps;
}>): Readonly<{ label: string }> {
    if (input.density === 'compact' && !input.streaming) {
        const startedAt = input.message.sourceCreatedAt ?? input.message.createdAt;
        const endedAt = input.message.sourceUpdatedAt;
        const duration = typeof endedAt === 'number' ? formatTranscriptNavigationDuration(endedAt - startedAt) : null;
        if (duration !== null) return { label: t('session.transcriptThinking.thoughtFor', { duration }) };
    }
    return { label: t('sessionInfo.thinking') };
}
