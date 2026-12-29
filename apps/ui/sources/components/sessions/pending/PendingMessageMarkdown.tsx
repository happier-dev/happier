import * as React from 'react';

import { MarkdownView } from '@/components/markdown/MarkdownView';
import { useMessageStructuredReferences } from '@/components/sessions/transcript/references/messageStructuredReferences';
import { useMessageInlineReferences } from '@/components/sessions/transcript/references/useMessageInlineReferences';
import { useTranscriptFileLinks } from '@/components/sessions/transcript/useTranscriptFileLinks';

const NO_PICTURES: Parameters<typeof useMessageInlineReferences>[0]['pictures'] = [];

export function PendingMessageMarkdown(props: Readonly<{
    text: string;
    referenceSource: Readonly<{ text: string; meta: unknown }> | null;
    sessionId: string;
    serverId?: string | null;
    workspacePath?: string | null;
    canOpenFiles: boolean;
    textStyle: React.ComponentProps<typeof MarkdownView>['textStyle'];
}>) {
    const { sessionId, serverId, workspacePath, canOpenFiles } = props;
    const { canOpen, onMarkdownLinkPress, openPath } = useTranscriptFileLinks({ sessionId, serverId, workspacePath, canOpenFiles });
    const markdown = {
        markdown: props.referenceSource?.text ?? props.text,
        profile: 'user' as const,
        textStyle: props.textStyle,
        workspaceFileLinks: canOpen,
        onLinkPress: onMarkdownLinkPress,
    };
    return props.referenceSource
        ? <PendingReferenceMarkdown markdown={markdown} meta={props.referenceSource.meta} sessionId={sessionId}
            serverId={serverId} openPath={openPath} />
        : <MarkdownView {...markdown} />;
}

function PendingReferenceMarkdown(props: Readonly<{
    markdown: React.ComponentProps<typeof MarkdownView>;
    meta: unknown;
    sessionId: string;
    serverId?: string | null;
    openPath: ReturnType<typeof useTranscriptFileLinks>['openPath'];
}>) {
    const projection = useMessageStructuredReferences({ meta: props.meta, text: props.markdown.markdown, ownSessionId: props.sessionId });
    const { inlineReferences } = useMessageInlineReferences({
        projection, pictures: NO_PICTURES, serverId: props.serverId, openPath: props.openPath,
    });
    return <MarkdownView {...props.markdown} inlineReferences={inlineReferences} />;
}
