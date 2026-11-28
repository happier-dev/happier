import * as React from 'react';
import type { ToolCall } from '@happier-dev/session-core/messages';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { HappierWorkUpdateCard } from '@happier-dev/plugin-ui/presentation';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { showArtifactHistorySheet } from '@/components/artifacts/ArtifactHistorySheet';
import { createArtifactActionsClient } from '@/components/artifacts/artifactActionsClient';
import { memoryDocumentHref } from '@/components/memory/memoryDocumentRoutes';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { renderWorkUpdateCardSurface, useWorkTheme, WORK_HOST } from '@/components/work/map/WorkMapView';
import { t } from '@/text';

import { useOptionalSessionTranscriptSource } from '../source/SessionTranscriptSourceContext';
import { readTranscriptMemoryMutationReference } from './transcriptToolResultCardModel';

type Receipt = NonNullable<ReturnType<typeof readTranscriptMemoryMutationReference>>;
type Change = Receipt['receipt']['changes'][number];

/** The sign a change line leads with (lab session-orchestration M1): added, changed, removed. */
const CHANGE_SIGN: Record<Change['kind'], string> = { added: '+', changed: '~', removed: '−' };

/** The fact's words as the Bot wrote them: the Action input carries the text of the one fact it saved. */
function readMutationText(tool: ToolCall): string | null {
    const input = tool.input as { input?: unknown } | null | undefined;
    const action = input && typeof input === 'object' && 'input' in input ? input.input : input;
    const text = action && typeof action === 'object' && 'text' in action ? (action as { text?: unknown }).text : null;
    return typeof text === 'string' && text.trim() ? text.trim() : null;
}
type UndoState = 'ready' | 'pending' | 'stale' | 'failed' | { readonly bodyVersion: number };

export const MemoryMutationActionResultReference = React.memo(function MemoryMutationActionResultReference(props: Readonly<{
    tool: ToolCall;
    serverId?: string;
}>) {
    const receipt = React.useMemo(() => readTranscriptMemoryMutationReference(props.tool), [props.tool]);
    const text = React.useMemo(() => readMutationText(props.tool), [props.tool]);
    return receipt ? <SavedMemoryReceipt receipt={receipt} text={text} serverId={props.serverId} /> : null;
});

function SavedMemoryReceipt({ receipt, text, serverId }: Readonly<{ receipt: Receipt; text: string | null; serverId?: string }>) {
    const theme = useWorkTheme();
    const source = useOptionalSessionTranscriptSource();
    const home = receipt.ref?.serverId ?? serverId ?? source?.serverId ?? null;
    const canInteract = source?.kind === 'app' && home !== null;
    const undo = receipt.receipt.undo;
    const { binding, execute } = useMountedActionExecution(canInteract ? home : null);
    const [state, setState] = React.useState<UndoState>('ready');

    const openHistory = () => {
        if (!binding?.isCurrent()) return;
        showArtifactHistorySheet({ artifactId: receipt.artifactId, name: t('memoryContext.memory.title'),
            client: createArtifactActionsClient(binding.scope), memoryReceipt: {
                bodyVersion: receipt.revision.bodyVersion, previousBodyVersion: undo?.bodyVersion, changes: receipt.receipt.changes,
            } });
    };
    const undoReceipt = async () => {
        if (!undo) return;
        setState('pending');
        try {
            const result = await execute('artifact.revisions.restore', undo);
            if (!result.ok) {
                setState(result.errorCode === 'version_mismatch' ? 'stale' : 'failed');
                return;
            }
            const restored = ArtifactActionOutputSchemasV1['artifact.revisions.restore'].safeParse(result.result);
            setState(restored.success ? restored.data.revision : 'failed');
        } catch {
            setState('failed');
        }
    };

    const message = state === 'stale' ? t('artifacts.browser.proposal.undoConflict')
        : state === 'failed' ? t('memoryContext.memory.refused')
        : typeof state === 'object' ? t('artifacts.browser.proposal.undone', { n: state.bodyVersion })
        : undefined;
    const navigate = canInteract ? source.navigate : null;
    const changes = receipt.receipt.changes;
    const count = (kind: Change['kind']) => changes.filter(change => change.kind === kind).length;
    // The saved fact's own words, with its sign; a change whose words this turn didn't write says its kind only.
    // Ids never show (they are the Action's pointer, not the person's words).
    const lines = changes.map(change => ({ key: `${change.kind}:${change.factId}`, sign: CHANGE_SIGN[change.kind],
        text: change.factId === receipt.factId && text ? text : null }));
    return <HappierWorkUpdateCard
        testID="transcript-memory-receipt"
        theme={theme}
        host={WORK_HOST}
        renderSurface={renderWorkUpdateCardSurface}
        mark={<Icon name="brain" size={ICON_SIZE.sm} />}
        title={t('botTemplates.memoryUpdated')}
        tone="neutral"
        meta={t('artifacts.browser.facts.version', { n: receipt.revision.bodyVersion })}
        state={t('botTemplates.memoryChanges', { added: count('added'), changed: count('changed'), removed: count('removed') })}
        details={lines.some(line => line.text) ? lines.filter(line => line.text).map(line => <View key={line.key} style={styles.line}>
            <Text variant="body" style={line.sign === '+' ? styles.added : styles.sign}>{line.sign}</Text>
            <Text variant="body" selectable style={styles.text}>{line.text}</Text>
        </View>) : undefined}
        leadingAction={navigate || (canInteract && binding) ? <>
            {navigate ? <RoundButton size="small" display="inverted" title={t('common.open')}
                onPress={() => navigate(memoryDocumentHref({ artifactId: receipt.artifactId }, { serverId: home }))} /> : null}
            {canInteract && binding ? <RoundButton testID="transcript-memory-receipt-history" size="small" display="inverted"
                title={t('artifacts.browser.proposal.openHistory')} onPress={openHistory} /> : null}
        </> : undefined}
        actions={canInteract && undo && (state === 'ready' || state === 'pending' || state === 'failed') ? <RoundButton
            testID="transcript-memory-receipt-undo"
            size="small"
            display="secondary"
            leading={<Icon name="arrow-counter-clockwise" size={ICON_SIZE.sm} />}
            title={t('common.undo')}
            loading={state === 'pending'}
            disabled={state === 'pending'}
            action={undoReceipt}
        /> : undefined}
    >
        {message ? <Text variant="meta" accessibilityLiveRegion="polite">{message}</Text> : null}
    </HappierWorkUpdateCard>;
}

const styles = StyleSheet.create((theme) => ({
    line: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8, minWidth: 0 },
    sign: { color: theme.colors.text.secondary, minWidth: theme.space.s10, textAlign: 'center' },
    added: { color: theme.colors.accent.blue, minWidth: theme.space.s10, textAlign: 'center' },
    text: { flex: 1, minWidth: 0, color: theme.colors.text.primary },
}));
