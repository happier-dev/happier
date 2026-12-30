import * as React from 'react';
import {
    resolveMainTranscriptRendererFrameHost,
} from '@/components/sessions/transcript/viewport/shell/mainTranscriptRendererFrameHost';

export function useMainTranscriptRendererFrameHost(params: Readonly<{
    chatListNativeId: string;
    layoutHeight: number;
    pinThresholdPx: number;
    platformOS: string;
    sessionEntryShouldFollowBottom: boolean;
    shortContentAt?: 'start' | 'end';
}>) {
    const {
        chatListNativeId,
        layoutHeight,
        pinThresholdPx,
        platformOS,
        sessionEntryShouldFollowBottom,
        shortContentAt,
    } = params;
    return React.useMemo(() => resolveMainTranscriptRendererFrameHost({
        layoutHeight,
        nativeID: chatListNativeId,
        pinThresholdPx,
        platformOS,
        sessionEntryShouldFollowBottom,
        shortContentAt,
    }), [
        chatListNativeId,
        layoutHeight,
        pinThresholdPx,
        platformOS,
        sessionEntryShouldFollowBottom,
        shortContentAt,
    ]);
}
