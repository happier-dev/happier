import * as React from 'react';

import { MarkdownView } from '@/components/markdown/MarkdownView';
import type { MarkdownInlineReferences } from '@/components/markdown/markdownInlineReferences';
import { useMessageStructuredReferences } from '@/components/sessions/transcript/references/messageStructuredReferences';
import { useMessageInlineReferences } from '@/components/sessions/transcript/references/useMessageInlineReferences';

const NO_PICTURES: Parameters<typeof useMessageInlineReferences>[0]['pictures'] = [];
const opensNothing = () => false;

/**
 * A queued utterance whose words place references: the committed row's own chips. The words are the
 * message's button, so a chip here is drawn but not pressed; the file itself opens from the row below.
 */
export function PendingMessageMarkdown(props: Readonly<{
    /** The prompt as sent, with its reference tokens. */
    text: string;
    meta: unknown;
    sessionId: string;
    serverId?: string | null;
    textStyle: React.ComponentProps<typeof MarkdownView>['textStyle'];
}>) {
    const projection = useMessageStructuredReferences({ meta: props.meta, text: props.text, ownSessionId: props.sessionId });
    const { inlineReferences } = useMessageInlineReferences({
        projection, pictures: NO_PICTURES, serverId: props.serverId, openPath: opensNothing,
    });
    const drawn = React.useMemo<MarkdownInlineReferences | undefined>(
        () => inlineReferences && { resolve: inlineReferences.resolve }, [inlineReferences],
    );
    return <MarkdownView markdown={props.text} profile="user" textStyle={props.textStyle} inlineReferences={drawn} />;
}
