import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { useHappierCopyFeedback } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useClipboardWriteResult } from '@/hooks/ui/useClipboardWrite';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { alertActionExecutionFailure } from '@/sync/ops/actions/alertActionExecutionFailure';
import { t } from '@/text';
import { isClipboardWriteCopied } from '@/utils/ui/clipboard';

/** What somebody was writing when they lost the right to post it: theirs to copy, in the composer's place. */
export function DiscussionHeldDraft(props: Readonly<{ text: string; scope: ServerAccountScope; onClose: () => void }>) {
    const { text, onClose } = props;
    const { clearCopiedFeedback, isCopied, markCopied } = useHappierCopyFeedback();
    const writeClipboard = useClipboardWriteResult(props.scope);
    const copy = React.useCallback(async () => {
        const result = await writeClipboard(text);
        if (isClipboardWriteCopied(result)) { markCopied(); return true; }
        clearCopiedFeedback();
        if (!result.ok) alertActionExecutionFailure(result, { fallbackMessage: t('items.failedToCopyToClipboard') });
        return false;
    }, [clearCopiedFeedback, markCopied, text, writeClipboard]);
    return <SurfaceCard testID="session-discussion-held-draft" style={styles.card}>
        <Text style={styles.label}>{t('session.collaboration.discussion.heldDraft.title')}</Text>
        <Text selectable testID="session-discussion-revoked-draft" style={styles.text}>{text}</Text>
        <View style={styles.actions}>
            <RoundButton testID="session-discussion-held-draft-copy" size="small" display="secondary"
                title={isCopied() ? t('common.copied') : t('common.copy')} onPress={() => void copy()} />
            <RoundButton testID="session-discussion-held-draft-copy-close" size="small"
                title={t('session.collaboration.discussion.heldDraft.copyAndClose')}
                onPress={() => void copy().then(copied => { if (copied) onClose(); })} />
        </View>
    </SurfaceCard>;
}

const styles = StyleSheet.create((theme) => ({
    card: { gap: theme.space.s8 },
    label: { color: theme.colors.text.secondary, ...Typography.variant('meta') },
    text: { color: theme.colors.text.primary, ...Typography.default() },
    actions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingTop: theme.space.s4 },
}));
