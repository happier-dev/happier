import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { executeSessionLifecycleAction } from '@/components/sessions/actions/sessionActionExecution';
import { describeBulkRowReason, describeBulkRowState, formatBulkSummary, summarizeBulkRows } from '@/components/sessions/bulkCompose/bulkSessionComposePresentation';
import { OneLineMessageBox } from '@/components/sessions/composer/OneLineMessageBox';
import { bulkChangeTargetKey, isBulkSessionRetryable, type BulkSessionChangeRow } from '@/components/sessions/authoring/bulk/executeBulkSessionChanges';
import { BACK_INK_ON_EDGE_STYLE } from '@/components/navigation/Header';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { usePhoneDestinationBack } from '@/components/ui/layout/usePageBackControl';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { sessionOrganizationActions } from '@/sync/ops/sessionOrganization/sessionOrganizationActions';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { showPutUnderSessionModal } from './PutUnderSessionModal';
import { useFolderWorkLeadNames } from './useFolderWorkLeadNames';
import { readFolderWorkRecipients, sendFolderWorkMessage, stopFolderWorkSession } from './folderWorkActions';
import { SessionWorkBoard, WorkAskingCauses } from './SessionWorkBoard';
import { SessionWorkList } from './SessionWorkList';
import { SessionWorkOverview } from './SessionWorkOverview';
import { SessionWorkSourcesProvider, type FolderWorkSources } from './sessionWorkSources';
import { FolderWorkRowActionsContext } from './WorkRowEnd';
import { WorkChosenHead, WorkFootBar } from './WorkFootBar';
import { selectWorkPieces } from './workPieces';
import { groupWorkByState, type WorkItem } from './workProjection';
import { useWorkSelection } from './workSelection';
import { useWorkViewPreference } from './workViewPreference';

export type FolderWorkViewProps = Readonly<{
    folderId: string;
    name: string;
    sources: FolderWorkSources;
    onOpenSession: (sessionId: string) => void;
}>;

export function FolderWorkView(props: FolderWorkViewProps) {
    return <SessionWorkSourcesProvider value={props.sources}><FolderWorkBody {...props} /></SessionWorkSourcesProvider>;
}

function FolderWorkBody({ folderId, name, sources, onOpenSession }: FolderWorkViewProps) {
    const { operationBinding: binding, projection } = sources;
    const scope = binding?.isCurrent() ? binding.scope : null;
    const serverId = scope?.serverId ?? null;
    const phone = useDeviceType() === 'phone';
    const { theme } = useUnistyles();
    const Back = usePhoneDestinationBack('folder-work-back');
    const topInset = useChromeSafeAreaInsets().top;
    const [storedView, setView] = useWorkViewPreference(scope, folderId, selectWorkPieces(projection, 'everything').defaultView === 'board' ? 'board' : 'list', 'folder');
    const view = storedView === 'board' ? 'board' : 'list';
    const groups = React.useMemo(() => groupWorkByState(projection), [projection]);
    const open = React.useCallback((item: WorkItem) => {
        if (item.open.kind === 'session') onOpenSession(item.open.sessionId);
    }, [onOpenSession]);
    const { keys, select, end } = useWorkSelection();
    const recipients = React.useMemo(() => serverId ? readFolderWorkRecipients(projection.sessions, keys, serverId) : [],
        [keys, projection.sessions, serverId]);
    const [message, setMessage] = React.useState('');
    const [sending, setSending] = React.useState(false);
    const [result, setResult] = React.useState<string | null>(null);
    const sendingRef = React.useRef(false);
    const [delivery, setDelivery] = React.useState<Readonly<{ message: string; rows: readonly BulkSessionChangeRow[] }> | null>(null);
    const [showDetails, setShowDetails] = React.useState(false);
    const retryTargets = React.useMemo(() => {
        if (!serverId || !delivery) return [];
        const failures = new Set(delivery.rows.filter(isBulkSessionRetryable).map(row => bulkChangeTargetKey(row.target)));
        return projection.sessions.flatMap(item => {
            if (item.open.kind !== 'session' || !item.folderSession?.canSend) return [];
            const target = { serverId, sessionId: item.open.sessionId, title: item.title };
            return failures.has(bulkChangeTargetKey(target)) ? [target] : [];
        });
    }, [delivery, projection.sessions, serverId]);
    const retryDraft = React.useMemo(() => {
        if (delivery?.message !== message || !delivery.rows.some(isBulkSessionRetryable)) return false;
        const submitted = new Set(delivery.rows.map(row => bulkChangeTargetKey(row.target)));
        return recipients.some(target => submitted.has(bulkChangeTargetKey(target)));
    }, [delivery, message, recipients]);
    const summary = delivery ? summarizeBulkRows(delivery.rows) : null;
    const deliveryHeadline = summary ? [
        formatBulkSummary(summary),
        summary.unconfirmed > 0 ? t('sessionWork.folder.summaryUnconfirmed', { count: summary.unconfirmed }) : null,
    ].filter(Boolean).join(' · ') : null;
    const send = async (retry: boolean) => {
        if (!binding || sendingRef.current || (!retry && retryDraft)) return;
        const words = retry ? delivery?.message ?? message : message;
        const prior = delivery?.message === words ? delivery : null;
        const submitted = sendFolderWorkMessage(binding, retry ? retryTargets : recipients, words);
        if (!submitted) return;
        sendingRef.current = true;
        setSending(true);
        setResult(null);
        if (!prior) {
            setDelivery(null);
            setShowDetails(false);
        }
        try {
            const rows = await submitted;
            if (!binding.isCurrent()) return;
            const byTarget = new Map(prior?.rows.map(row => [bulkChangeTargetKey(row.target), row]));
            for (const row of rows) byTarget.set(bulkChangeTargetKey(row.target), row);
            const outcomes = [...byTarget.values()];
            setDelivery({ message: words, rows: outcomes });
            if (!outcomes.some(isBulkSessionRetryable)) setMessage(current => current === words ? '' : current);
        } catch {
            if (binding.isCurrent()) setResult(t('common.error'));
        } finally {
            sendingRef.current = false;
            setSending(false);
        }
    };
    const writable = projection.sessions.filter(item => item.folderSession?.canSend);
    const working = groups.working.filter(item => item.folderSession?.canSend);
    const readyKeys = new Set(projection.pieces.flatMap(({ group, key }) => group === 'ready_for_review' ? [key] : []));
    const ready = writable.filter(({ key }) => readyKeys.has(key));
    const chosenMarks = React.useMemo(() => projection.pieces.flatMap(({ key, group }) => keys.has(key) ? [{ key, state: group }] : []), [keys, projection.pieces]);
    const onStop = React.useCallback(async (item: WorkItem) => {
        if (!binding) return;
        const result = await stopFolderWorkSession(binding, item);
        const outcome = result?.outcomes[0];
        if (!outcome || !binding.isCurrent()) return;
        setResult(outcome.status === 'done' ? t('sessionWork.folder.stopped', { name: item.title })
            : outcome.reason ?? t('sessionWork.folder.awaitingStop', { name: item.title }));
    }, [binding]);
    const onArchive = React.useCallback(async (item: WorkItem) => {
        if (!binding?.isCurrent() || item.open.kind !== 'session' || !item.folderSession?.canArchive) return;
        if (!await Modal.confirm(t('sessionInfo.archiveSession'), t('sessionInfo.archiveSessionConfirm'), { destructive: true })) return;
        if (!binding.isCurrent()) return;
        const { serverId, accountId } = binding.scope;
        const outcome = await executeSessionLifecycleAction('session.archive', item.open.sessionId, { serverId, expectedAccountId: accountId, confirmed: true, alsoArchiveReports: false });
        if (binding.isCurrent() && !outcome.success) setResult(outcome.message ?? t('common.error'));
    }, [binding]);
    const onMoveOut = React.useCallback(async (item: WorkItem) => {
        if (!binding?.isCurrent() || item.open.kind !== 'session' || !item.folderSession) return;
        const { serverId, accountId } = binding.scope;
        const outcome = await sessionOrganizationActions.setSection(item.open.sessionId, null, { serverId, expectedAccountId: accountId });
        if (binding.isCurrent() && !outcome.ok) setResult(outcome.error);
    }, [binding]);
    const lead = useFolderWorkLeadNames(binding, projection.sessions);
    const onPutUnder = React.useCallback((item: WorkItem) => {
        if (!binding?.isCurrent() || item.open.kind !== 'session') return;
        showPutUnderSessionModal({ sessionId: item.open.sessionId, serverId: binding.scope.serverId, binding });
    }, [binding]);
    const rowActions = React.useMemo(() => ({ onStop, onArchive, onMoveOut, onPutUnder, leadNames: lead.names, oneLead: lead.leadName !== undefined }),
        [lead.leadName, lead.names, onArchive, onMoveOut, onPutUnder, onStop]);
    return (
        <FolderWorkRowActionsContext.Provider value={rowActions}>
            <View style={styles.page} testID="folder-work">
                <View style={[styles.header, phone ? [styles.phoneHeader, { paddingTop: topInset + theme.space.s12 }] : null]}>
                    <View style={styles.name}>
                        {Back ? <Back style={BACK_INK_ON_EDGE_STYLE} /> : null}
                        <Icon name="folder-open" size={18} color={theme.colors.text.primary} />
                        <View style={styles.words}>
                            <Text variant="label" emphasis="semiBold" accessibilityRole="header" numberOfLines={1}>{name}</Text>
                            <Text variant="meta" numberOfLines={1} style={styles.quiet}>{lead.leadName
                                ? t('stepIn.show.ledBy', { count: projection.sessions.length, lead: lead.leadName })
                                : t('sessionWork.folder.noLead', { count: projection.sessions.length })}</Text>
                        </View>
                    </View>
                    <SegmentedTabBar
                        testIDPrefix="folder-work-view"
                        accessibilityLabel={t('sessionWork.view.a11y')}
                        segmentSizing={phone ? 'equal' : 'content'}
                        tabs={[{ id: 'list' as const, label: t('sessionWork.view.list') }, { id: 'board' as const, label: t('sessionWork.view.board') }]}
                        activeTabId={view}
                        onSelectTab={setView}
                    />
                </View>
                <ScrollView style={styles.work} contentContainerStyle={phone ? styles.phoneContent : styles.content}>
                    {view === 'board' ? <>
                        <SessionWorkOverview projection={projection} size={phone ? 'pane' : 'page'} onOpenItem={open}
                            workingLabel={groups.working.length === 0 ? '' : lead.leadName ? t('sessionWork.folder.workingLed', { count: groups.working.length, lead: lead.leadName })
                                : t('sessionWork.folder.workingUnled', { count: groups.working.length })}
                            asking={phone ? <WorkAskingCauses projection={projection} serverId={serverId} onOpenItem={open} /> : undefined} />
                        {phone ? <SessionWorkBoard projection={projection} serverId={serverId} layout="tabs" onOpenItem={open} />
                            : <View style={styles.board}><SessionWorkBoard projection={projection} serverId={serverId} layout="columns" onOpenItem={open} /></View>}
                    </> : <SessionWorkList sessionId={null} serverId={serverId} projection={projection} groups={groups} show="everything" onOpenItem={open} />}
                </ScrollView>
                <WorkFootBar testID="folder-work-foot" style={phone ? null : styles.foot}>
                    {keys.size > 0 ? <WorkChosenHead marks={chosenMarks} count={keys.size} onEnd={end}
                        othersWorking={groups.working.filter(item => !keys.has(item.key)).length} /> : writable.length > 0 ? <View style={styles.who}>
                        <Text variant="label" emphasis="semiBold" style={phone ? styles.whoAlone : null}>{t('sessionWork.folder.whoGets')}</Text>
                        {([['all', writable], ['working', working], ['ready', ready]] as const).map(([who, items]) => items.length === 0 ? null : (
                            <RoundButton key={who} testID={`folder-work-to-${who}`} size="small" display="secondary" title={t(`sessionWork.folder.${who}`, { count: items.length })}
                                onPress={() => select(items.map(item => item.key))} />
                        ))}
                    </View> : null}
                    <View style={styles.rule} />
                    <OneLineMessageBox testID="folder-work-message" value={message} onChangeText={setMessage} sending={sending} style={styles.field}
                        sendDisabled={retryDraft || recipients.length === 0}
                        placeholder={recipients.length === 0 ? t('sessionWork.folder.choose')
                            : recipients.length === 1 ? t('session.collaboration.discussion.controls.writeTo', { name: recipients[0]!.title ?? '' })
                                : t('sessionWork.folder.recipients', { count: recipients.length })}
                        onSend={() => { void send(false); }} />
                    {delivery || result ? <View style={styles.said}>
                        {delivery && deliveryHeadline ? <>
                            <View style={styles.controls}>
                                <Text variant="meta" testID="folder-work-send-summary" accessibilityLiveRegion="polite">{deliveryHeadline}</Text>
                                <TextLinkButton label={t('common.details')} expanded={showDetails} onPress={() => setShowDetails(value => !value)} />
                                {retryTargets.length > 0 ? <TextLinkButton testID="folder-work-send-retry"
                                    label={t('sessionWork.folder.retrySend')} disabled={sending} onPress={() => { void send(true); }} /> : null}
                            </View>
                            {showDetails ? delivery.rows.map(row => {
                                const state = describeBulkRowState(row)?.label ?? t('sessionWork.questions.unconfirmed');
                                const words = [row.target.title ?? row.target.sessionId, state, describeBulkRowReason(row)].filter(Boolean);
                                return <Text key={bulkChangeTargetKey(row.target)} variant="meta">{words.join(' · ')}</Text>;
                            }) : null}
                        </> : null}
                        {result ? <Text variant="meta" accessibilityLiveRegion="polite">{result}</Text> : null}
                    </View> : null}
                </WorkFootBar>
            </View>
        </FolderWorkRowActionsContext.Provider>
    );
}

const styles = StyleSheet.create(theme => ({
    page: { flex: 1 },
    header: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s24, paddingHorizontal: theme.space.s24, paddingVertical: theme.space.s12 },
    phoneHeader: { flexDirection: 'column', alignItems: 'stretch', gap: theme.space.s10, paddingHorizontal: theme.space.s16 },
    name: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, flexShrink: 1, minWidth: 0 },
    words: { flexShrink: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary },
    controls: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
    foot: { marginHorizontal: theme.space.s24, marginBottom: 18 },
    whoAlone: { flexBasis: '100%' },
    who: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s6, paddingHorizontal: theme.space.s16, paddingTop: theme.space.s10 },
    rule: { height: StyleSheet.hairlineWidth, marginTop: theme.space.s10, backgroundColor: theme.colors.border.default },
    field: { borderWidth: 0, backgroundColor: 'transparent' },
    said: { paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s4, gap: theme.space.s4 },
    work: { flex: 1 },
    content: { flexGrow: 1, paddingHorizontal: theme.space.s24, paddingTop: theme.space.s8, paddingBottom: theme.space.s16 },
    phoneContent: { paddingTop: theme.space.s8, paddingBottom: theme.space.s16, gap: 18 },
    // The Board goes out to the page's border; its names and cards stand where the page's text does.
    board: { flexGrow: 1, marginHorizontal: -theme.space.s8 },
}));
