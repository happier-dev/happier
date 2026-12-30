import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';
import { happierPageRowDividerWidth, useHappierPageSection } from '@happier-dev/plugin-ui/presentation';

import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { resolveSessionStopFailureMessage } from '@/components/sessions/sessionStopArchiveFlow';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useSessionSelector } from '@/sync/store/hooks';
import { Modal } from '@/modal';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { takesReply, type InvestigationRow } from './investigation';
import { readRefusedStop, type InboxInvestigationGroup } from './useInboxInvestigations';
import { describeInvestigationEnd } from './InvestigationReplies';

export type InboxInvestigationState = 'looks' | 'ready' | 'finished';

function asSentence(words: string): string {
    if (/[.!?。！？]$/u.test(words)) return words;
    return words + (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(words) ? '。' : '.');
}

/** The rows become ordinary ones again; when it could not be stopped the person hears why. */
export async function stopInboxInvestigation(group: Pick<InboxInvestigationGroup, 'stop'>): Promise<void> {
    const stopped: unknown = await group.stop().catch((error: unknown) => error);
    const refused = typeof stopped === 'object' && stopped !== null && 'ok' in stopped && stopped.ok === true && 'result' in stopped
        ? readRefusedStop(stopped.result) : null;
    const failure = refused ? resolveSessionStopFailureMessage(refused, t('common.requestFailed'))
        : resolveActionExecutionFailureMessage(stopped, t('common.requestFailed'));
    if (failure) Modal.alert(t('common.error'), failure);
}

/** Above the rows an Agent looks into together: that it looks and only reads, then its reason and the way to its replies. */
export const InboxInvestigationHead = React.memo(function InboxInvestigationHead(props: Readonly<{
    sessionId: string;
    serverId: string;
    /** The first picked Session: its Agent looks, so its mark stands here until the new Session has one. */
    like?: string | null;
    /** No rows of this group are left under it. */
    alone?: boolean;
    state: InboxInvestigationState;
    /** How many things were looked into. */
    count: number;
    rows: readonly InvestigationRow[];
    /** What they have in common, in a few words; `null` when nothing, absent while no finding was given. */
    reason?: string | null;
    onStop: () => Promise<void> | void;
    onOpen: () => void;
}>) {
    const { sessionId, serverId, state, count, rows } = props;
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const metadata = useSessionSelector(sessionId, serverId, session => session?.metadata ?? null);
    const like = useSessionSelector(props.like ?? '', serverId, session => session?.metadata ?? null);
    const agentId = resolveAgentIdFromSessionMetadata(metadata) ?? resolveAgentIdFromSessionMetadata(like);
    const section = useHappierPageSection();
    // A stop can take a while; the press is seen at once.
    const [stopping, setStopping] = React.useState(false);
    const stop = async () => { setStopping(true); await props.onStop(); setStopping(false); };
    const agent = (agentId && resolveAgentCatalogTitle(agentId)) || t('askSomebody.kinds.agent');
    const waiting = rows.filter(row => row.status === 'ready').length;
    const reason = props.reason === null ? t('investigation.noReason', { count }) : props.reason;
    // Nothing here takes a reply, so its reason is the whole result.
    const onlyWords = state === 'finished' && rows.length > 0 && !rows.some(takesReply);
    const title = state === 'looks' ? t('investigation.looks', { agent, count })
        : state === 'ready' ? [reason && asSentence(reason), t('investigation.wrote', { agent })].filter(Boolean).join(' ')
        : props.reason === undefined ? t('investigation.unfinished', { agent, count })
        : onlyWords && reason ? reason
        : t('investigation.finished', { agent, count });
    const line = state === 'looks' ? t('investigation.onlyReads', { count }) : state === 'finished' && props.reason === undefined ? t('investigation.openForWhy')
        : onlyWords && reason ? t('investigation.finished', { agent, count })
        : state === 'ready' && waiting === rows.length ? t('investigation.nothingOut')
        : rows.length > 0 && rows.every(row => row.status === 'gone' || row.statusBeforeTakeOut === 'gone') ? t('tools.askUserQuestion.withdrawn')
        : describeInvestigationEnd(rows) || (props.reason === null && reason) || (rows.length > 0 ? t('investigation.nothingOut') : '');
    const spinner = state === 'looks' ? <ActivitySpinner size="small" color={theme.colors.text.secondary} /> : null;
    const controls = state === 'looks' ? <>
        {phone ? null : spinner}
        <TextLinkButton testID="inbox.investigation.stop" label={t('common.stop')} disabled={stopping} onPress={stop} />
    </> : state === 'ready'
        ? <RoundButton testID="inbox.investigation.look" size={phone ? 'normal' : 'small'} title={t('investigation.lookAt', { count: waiting || count })} onPress={props.onOpen} />
        : <RoundButton testID="inbox.investigation.open" size={phone ? 'normal' : 'small'} display="secondary" title={t('investigation.openIt')} onPress={props.onOpen} />;
    return (
        <View testID={`inbox.investigation:${sessionId}`} accessibilityLiveRegion="polite" style={styles.head}>
            <View style={styles.mark}><SessionAgentCatalogIdentityIcon agentId={agentId ?? ''} machineId={null} serverId={serverId} size={ICON_SIZE.md} /></View>
            <View style={styles.body}>
                <View style={styles.text}>
                    <Text variant="label" emphasis="semiBold">{title}</Text>
                    {line ? <Text variant="body" style={styles.quiet}>{line}</Text> : null}
                </View>
                <View style={styles.controls}>{controls}</View>
            </View>
            {phone && spinner ? <View style={styles.mark}>{spinner}</View> : null}
            {phone && section && !props.alone ? <View style={[styles.divider, { height: happierPageRowDividerWidth(), backgroundColor: section.rowDividerColor }]} /> : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    head: { flexDirection: 'row', gap: theme.space.s12, paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s12, backgroundColor: theme.colors.surface.inset },
    // As wide as the marks of the rows under it, so their words stand on one edge.
    mark: { width: ICON_SIZE.lg, alignItems: 'center', paddingTop: 2 },
    divider: { position: 'absolute', bottom: 0, right: 0, left: theme.space.s16 + ICON_SIZE.lg + theme.space.s12 },
    body: { flex: 1, minWidth: 0, flexDirection: { xs: 'column', md: 'row' }, alignItems: { xs: 'flex-start', md: 'center' }, gap: { xs: theme.space.s10, md: theme.space.s12 } },
    text: { flexGrow: { xs: 0, md: 1 }, flexShrink: 1, minWidth: 0 },
    controls: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    quiet: { color: theme.colors.text.secondary },
}));
