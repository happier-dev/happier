import type { TranscriptToolCalls } from '@happier-dev/protocol/sessions/metadata/transcriptToolCalls';

export function resolveTranscriptToolVisibility(input: Readonly<{
    sessionOverride?: TranscriptToolCalls;
    isBot: boolean;
    accountToolCalls?: TranscriptToolCalls;
    groupingMode?: 'turns' | 'linear';
    groupToolCalls?: boolean;
    collapsedPreviewCount?: number;
}>) {
    const toolCalls = input.sessionOverride ?? (input.isBot
        ? 'hidden'
        : input.accountToolCalls ?? 'shown');
    const showToolCalls = toolCalls === 'shown';
    return {
        toolCalls,
        showToolCalls,
        groupingMode: toolCalls === 'hidden' || input.groupingMode === 'turns' ? 'turns' as const : 'linear' as const,
        groupToolCalls: !showToolCalls || input.groupToolCalls === true,
        collapsedPreviewCount: showToolCalls ? input.collapsedPreviewCount ?? 0 : 0,
        autoExpand: showToolCalls,
    };
}
