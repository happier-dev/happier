import * as React from 'react';
import { View } from 'react-native';

import { MarkdownView } from '@/components/markdown/MarkdownView';
import { useTranscriptMarkdownTextStyle } from '@/components/sessions/transcript/transcriptMarkdownTypography';
import { UserMessageBubble, userMessageBubbleAlignerStyle } from '@/components/sessions/transcript/UserMessageBubble';

/** What the person wrote about a waiting plan is their message in this chat, and looks like one. */
export function PlanChangeMessage({ text }: Readonly<{ text: string }>) {
    const textStyle = useTranscriptMarkdownTextStyle();
    return (
        <View style={userMessageBubbleAlignerStyle}>
            <UserMessageBubble testID="plan-change-message">
                <MarkdownView markdown={text} selectable profile="user" textStyle={textStyle} />
            </UserMessageBubble>
        </View>
    );
}
