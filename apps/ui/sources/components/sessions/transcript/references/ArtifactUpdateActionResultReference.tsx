import * as React from 'react';
import type { ToolCall } from '@happier-dev/session-core/messages';

import { showArtifactHistorySheet } from '@/components/artifacts/ArtifactHistorySheet';
import { createArtifactActionsClient } from '@/components/artifacts/artifactActionsClient';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';

import { TranscriptQuietLine } from '../markers/TranscriptQuietLine';
import { useOptionalSessionTranscriptSource } from '../source/SessionTranscriptSourceContext';
import { readTranscriptArtifactUpdateReference } from './transcriptToolResultCardModel';

type Saved = NonNullable<ReturnType<typeof readTranscriptArtifactUpdateReference>>;

/**
 * An edit saved without its editor open has no Undo (the open editor owns that); the earlier text is in
 * its history, opened on what this save changed (lab side-chats-anywhere `across:artifact:away`).
 */
export const ArtifactUpdateActionResultReference = React.memo(function ArtifactUpdateActionResultReference(props: Readonly<{
    tool: ToolCall;
    serverId?: string;
}>) {
    const saved = React.useMemo(() => readTranscriptArtifactUpdateReference(props.tool), [props.tool]);
    return saved ? <SavedArtifactLine saved={saved} serverId={props.serverId} /> : null;
});

function SavedArtifactLine({ saved, serverId }: Readonly<{ saved: Saved; serverId?: string }>) {
    const source = useOptionalSessionTranscriptSource();
    const home = serverId ?? source?.serverId ?? null;
    const canInteract = source?.kind === 'app' && home !== null;
    const { binding } = useServerCredentialAccountScopeBinding(canInteract ? home : null);
    const name = saved.title ?? t('artifacts.untitled');
    const openHistory = () => {
        if (!binding?.isCurrent()) return;
        showArtifactHistorySheet({ artifactId: saved.artifactId, name, client: createArtifactActionsClient(binding.scope),
            ...(saved.replacedBodyVersion === null ? {} : { compareFromBodyVersion: saved.replacedBodyVersion }) });
    };
    return <TranscriptQuietLine
        testID="transcript-artifact-saved"
        icon="clock-counter-clockwise"
        action={canInteract && binding ? <TextLinkButton testID="transcript-artifact-saved-history" size="meta"
            label={t('artifacts.browser.proposal.openHistory')} onPress={openHistory} /> : undefined}
    >
        {`${t('session.transcriptLines.savedTo', { name })} · ${t('artifacts.browser.facts.version', { n: saved.revision.bodyVersion })}`}
    </TranscriptQuietLine>;
}
