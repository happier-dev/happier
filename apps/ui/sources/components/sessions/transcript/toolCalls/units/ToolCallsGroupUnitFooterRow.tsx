import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import {
    type TranscriptSessionCommonProps,
    useTranscriptSessionCommon,
} from '@/components/sessions/transcript/transcriptSessionCommon';

import {
    resolveToolCallsGroupChromeVariant,
    ToolCallsGroupUnitRowFrame,
} from './toolCallsGroupChrome';
import type { ToolCallsGroupUnitRowCommonProps } from './unitRowProps';

type ToolCallsGroupUnitFooterRowProps = ToolCallsGroupUnitRowCommonProps & Readonly<{
    hasVisibleTools: boolean;
}>;

export const ToolCallsGroupUnitFooterRow = React.memo(function ToolCallsGroupUnitFooterRow(
    props: ToolCallsGroupUnitFooterRowProps,
) {
    const transcriptSessionCommon = useTranscriptSessionCommon();

    return (
        <ToolCallsGroupUnitFooterRowWithSessionCommon
            {...props}
            forkCommon={transcriptSessionCommon.fork}
            messageDisplayCommon={transcriptSessionCommon.messageDisplay}
            toolChromeCommon={transcriptSessionCommon.toolChrome}
            toolRouteCommon={transcriptSessionCommon.toolRoute}
        />
    );
});

// Bottom cap only: recomposes the grouped card's trailing paddings (cards:
// body 6 + contentRow 6; feed-background: body 6 + cap padding). Plain feed is a run: its group ends
// with no space of its own, and the list decides the space after it from the next row
// (`transcriptRowRhythm.ts`). A header-only group has no body, so its cap paints only the corners
// and cap padding.
export const ToolCallsGroupUnitFooterRowWithSessionCommon = React.memo(function ToolCallsGroupUnitFooterRowWithSessionCommon(
    props: ToolCallsGroupUnitFooterRowProps & TranscriptSessionCommonProps,
) {
    const variant = resolveToolCallsGroupChromeVariant(props.toolChromeCommon);

    return (
        <ToolCallsGroupUnitRowFrame
            variant={variant}
            position="footer"
            unitTestID="transcript-tool-calls-unit-footer"
        >
            <View style={!props.hasVisibleTools || variant === 'feed' ? styles.footerBodyNone : variant === 'cards' ? styles.footerBodyCards : styles.footerBodyFeedBackground} />
        </ToolCallsGroupUnitRowFrame>
    );
});

const styles = StyleSheet.create(() => ({
    footerBodyCards: {
        height: 12,
    },
    footerBodyFeedBackground: {
        height: 6,
    },
    footerBodyNone: {
        height: 0,
    },
}));
