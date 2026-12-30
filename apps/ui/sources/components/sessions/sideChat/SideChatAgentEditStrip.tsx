import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useOptionalCurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import type { CurrentUiContextAgentEdit, CurrentUiContextAgentEditOutcome, CurrentUiContextRecordRef } from '@/components/appShell/currentUiContext/currentUiContextModel';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { COMPOSER_CONTENT_HORIZONTAL_INSET } from '@/components/sessions/agentInput/composerContentInset';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

const UNDONE_NOTICE_KEY = 'sideChat.agentEdit.undone';
type UnsettledOutcome = Exclude<CurrentUiContextAgentEditOutcome, 'done'>;
/** Why the edit stands as it is: newer typing, a waiting approval, the owner's own reason, or that nothing happened. */
const outcomeText = (outcome: UnsettledOutcome) => typeof outcome === 'object' ? outcome.refused
    : t(outcome === 'stale' ? 'sideChat.agentEdit.changedSince'
        : outcome === 'approvalRequested' ? 'artifacts.browser.proposal.approvalPending' : 'artifacts.browser.proposal.actionFailed');
const noSubscription = () => () => {};
const noEdit = () => null;

/**
 * The one-click Undo for the agent edit this Side Chat's own turn made on the mounted record
 * (Plan F OF-4). The editor owns the edit, its words and its acknowledged inverse; this strip
 * only shows them while that editor is mounted, and says so when the person's newer typing
 * makes Undo unsafe.
 */
export const SideChatAgentEditStrip = React.memo(function SideChatAgentEditStrip(props: Readonly<{
    sessionId: string;
    recordPin?: CurrentUiContextRecordRef;
    scope?: ServerAccountScope;
    /** The minimized bar's one line (lab floating:collapsed:done). */
    compact?: boolean;
    /** Shown while there is no edit to offer. */
    fallback?: React.ReactNode;
}>) {
    const { sessionId, recordPin, scope } = props;
    const reader = useOptionalCurrentUiContextReader();
    const read = React.useCallback(() => {
        const edit = reader?.readAgentEdit?.(recordPin, scope) ?? null;
        return edit?.sessionId === sessionId ? edit : null;
    }, [reader, recordPin, scope, sessionId]);
    const edit = React.useSyncExternalStore(reader?.subscribe ?? noSubscription, read, noEdit);
    return edit ? <AgentEditStrip edit={edit} compact={props.compact === true} /> : props.fallback ?? null;
});

function publishUnsettled(outcome: UnsettledOutcome, retry?: () => void) {
    publishPresentationNotice({ key: UNDONE_NOTICE_KEY, severity: outcome === 'approvalRequested' ? 'info' : 'warning', message: outcomeText(outcome),
        ...(retry ? { action: { label: t('sideChat.agentEdit.redo'), run: retry } } : {}) });
}

function AgentEditStrip({ edit, compact }: Readonly<{ edit: CurrentUiContextAgentEdit; compact: boolean }>) {
    const [unsettled, setUnsettled] = React.useState<UnsettledOutcome | null>(null);
    // A new edit (or the same one put back) is a fresh offer.
    React.useEffect(() => setUnsettled(null), [edit]);
    const redo = React.useCallback(async () => {
        const outcome = await edit.redo();
        if (outcome === 'done') return;
        // The notice is the only Redo here, so it stays unless another press can't help.
        publishUnsettled(outcome, outcome === 'approvalRequested' || outcome === 'stale' ? undefined : () => { void redo(); });
    }, [edit]);
    const undo = React.useCallback(async () => {
        const outcome = await edit.undo();
        if (outcome !== 'done') {
            setUnsettled(outcome);
            // The bar's one line has no room for the reason.
            if (compact) publishUnsettled(outcome);
            return;
        }
        publishPresentationNotice({
            key: UNDONE_NOTICE_KEY,
            severity: 'info',
            message: t('sideChat.agentEdit.undoneToast'),
            action: { label: t('sideChat.agentEdit.redo'), run: () => { void redo(); } },
        });
    }, [compact, edit, redo]);
    const canUndo = edit.state === 'applied' && unsettled !== 'stale' && unsettled !== 'approvalRequested';
    if (compact) {
        return <View testID="side-chat-agent-edit-bar" style={styles.bar} accessibilityLiveRegion="polite">
            <Icon name={edit.state === 'undone' ? 'arrow-counter-clockwise' : 'check'} size={ICON_SIZE.sm} />
            <Text variant="meta" style={styles.detail} numberOfLines={1}>{edit.state === 'undone' ? t('sideChat.agentEdit.undone') : edit.title}</Text>
            {canUndo ? <RoundButton testID="side-chat-agent-edit-undo" size="small" display="inverted" title={t('common.undo')} action={undo} /> : null}
        </View>;
    }
    if (edit.state === 'undone') {
        return <View testID="side-chat-agent-edit-settled" style={styles.settled} accessibilityRole="text" accessibilityLiveRegion="polite">
            <Icon name="arrow-counter-clockwise" size={ICON_SIZE.sm} />
            <Text variant="meta" style={styles.detail} numberOfLines={2}>{t('sideChat.agentEdit.undone')}</Text>
        </View>;
    }
    return <View testID="side-chat-agent-edit" style={styles.strip} accessibilityRole="summary">
        <Icon name={edit.icon ?? 'file-text'} size={ICON_SIZE.sm} />
        <View style={styles.text}>
            <Text variant="body" emphasis="semiBold" style={styles.title} numberOfLines={1}>{edit.title}</Text>
            {unsettled || edit.detail ? <Text variant="meta" style={[styles.detail, unsettled ? null : styles.quiet]} numberOfLines={unsettled ? 2 : 1} accessibilityLiveRegion="polite">
                {unsettled ? outcomeText(unsettled) : edit.detail}
            </Text> : null}
        </View>
        {canUndo ? <RoundButton testID="side-chat-agent-edit-undo" size="small" display="secondary"
            title={t('common.undo')} action={undo} /> : null}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    // On the composer card's edges, a card of its own (lab `.sca-undo`).
    strip: {
        flexDirection: 'row', alignItems: 'center', gap: theme.space.s8,
        marginHorizontal: COMPOSER_CONTENT_HORIZONTAL_INSET,
        paddingVertical: theme.space.s8, paddingLeft: theme.space.s12, paddingRight: theme.space.s8,
        borderRadius: theme.borderRadius.lg, borderWidth: 1, borderColor: theme.colors.border.subtle,
        backgroundColor: theme.colors.surface.base,
    },
    settled: {
        flexDirection: 'row', alignItems: 'center', gap: theme.space.s8,
        marginHorizontal: COMPOSER_CONTENT_HORIZONTAL_INSET,
        paddingVertical: theme.space.s6, paddingHorizontal: theme.space.s4,
    },
    bar: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, flexShrink: 1, minWidth: 0 },
    text: { flex: 1, minWidth: 0 },
    title: { color: theme.colors.text.primary },
    detail: { color: theme.colors.text.secondary, flexShrink: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.tertiary },
}));
