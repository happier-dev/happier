import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID, NotificationsNotifyMeResultV1Schema } from '@happier-dev/protocol/account/notifications/notifyMeV1';
import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/settings/notificationChannels';
import { HealthCheckAlertChannelV1Schema } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { sendMorningDigestV1, type MorningDigestV1 } from '@happier-dev/protocol/workflows/builtins/morningDigestProjection';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { MultiTextInput } from '@/components/ui/forms/MultiTextInput';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { Text } from '@/components/ui/text/Text';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import type { NotificationSendTo } from '@/components/workflows/triggers/sessionTriggerForm';
import { SendToSelect } from '@/components/workflows/triggers/TriggerPopover';
import { useNotifyMeChannelOptions, type SendToOption } from '@/components/workflows/triggers/useTriggerThenOptions';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { randomUUID } from '@/platform/randomUUID';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { describeMorningBrief } from './MorningBriefView';
import { listMorningBriefGaps, listMorningBriefNews } from './morningBrief';

const TEST_ID = 'morning-brief-send';
const MESSAGE_MAX_HEIGHT_PX = 260;
/** The brief already reaches the person in these; a copy goes somewhere else. */
const OWN_CHANNELS: readonly string[] = [BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID, BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID];

/** The brief as plain words, for a place that isn't Happier. */
export function writeMorningBriefText(brief: MorningDigestV1, now: number): string {
    const name = (title: string | undefined) => title ?? t('message.provenanceSession');
    const line = (title: string, words?: string) => `- ${words ? `${title}: ${words}` : title}`;
    const gaps = listMorningBriefGaps(brief);
    return [
        describeMorningBrief(brief, now),
        ...(brief.needsYou.length ? ['', t('settingsOverview.attentionTitle'), ...brief.needsYou.map(row => line(name(row.source.title), row.decision.subject))] : []),
        ...(listMorningBriefNews(brief).length ? ['', t('morningBrief.away'), ...listMorningBriefNews(brief).map(news => news.kind === 'lead' ? line(name(news.row.source.title), news.row.recap.text)
            : news.kind === 'decision' ? line(name(news.row.source.title), joinHappierFacts(news.row.decision.subject, news.row.decision.answer)) : line(name(news.row.source.title), news.row.title))] : []),
        ...(gaps.length ? ['', t('morningBrief.leftOut', { count: gaps.length })] : []),
    ].join('\n');
}

type SendProps = Readonly<{ brief: MorningDigestV1; lifetime: ServerAccountScopeLifetime }>;

export function showMorningBriefSendSheet(props: SendProps): void {
    Modal.show({ component: MorningBriefSendSheet, webPlacement: 'top', props,
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md' }, testID: TEST_ID } });
}

/** The account a copy leaves from and whose it is; nothing for a connection this person can't read. */
function describeSender({ label, accountName, ownerName }: SendToOption): string | undefined {
    const account = accountName ?? label;
    if (ownerName) return t('morningBrief.sendFrom', { account: t('waysToHelp.theirs', { account, owner: ownerName }) });
    return accountName ? t('morningBrief.sendFrom', { account }) : undefined;
}

/** Who gets the copy, and from which account it comes. */
export function MorningBriefSendTo({ options, to, onChange, failure }: Readonly<{ options: readonly SendToOption[]; to: NotificationSendTo | null;
    onChange: (to: NotificationSendTo | null) => void }> & Pick<React.ComponentProps<typeof SendToSelect>, 'failure'>) {
    const chosen = options.find(option => option.value === to?.channelId);
    return <SendToSelect testID={`${TEST_ID}.to`} options={options} selected={to ? [to] : []} machineId={null}
        description={chosen && describeSender(chosen)} failure={failure}
        // One place: choosing another takes its turn.
        onChange={next => onChange(next.at(-1) ?? null)} />;
}

/** One copy to one place: the person sees who gets it and every word of it, and Send is their approval of exactly that. */
function MorningBriefSendSheet({ brief, lifetime, setChrome, onClose }: SendProps & CustomModalInjectedProps) {
    const gutter = useFlowSheetGutterPx();
    const [to, setTo] = React.useState<NotificationSendTo | null>(null);
    const channels = useNotifyMeChannelOptions(true, lifetime, to);
    const [message, setMessage] = React.useState(() => writeMorningBriefText(brief, Date.now()));
    const [pending, setPending] = React.useState(false);
    const [problem, setProblem] = React.useState<string | null>(null);
    const options = React.useMemo(() => channels.result?.kind === 'ready' ? channels.result.options.filter(option => !OWN_CHANNELS.includes(option.value)) : [], [channels.result]);
    const send = React.useCallback(async () => {
        if (!to) return;
        setPending(true);
        setProblem(null);
        try {
            const { serverId, accountId } = lifetime.scope;
            const result = await sendMorningDigestV1({ brief, destination: HealthCheckAlertChannelV1Schema.parse(to), message, review: async () => true, execute: createFrontDoorActionExecute(),
                context: { surface: 'ui', authority: 'present_user', serverId, runtimeAccountId: accountId, actionRequestId: randomUUID() } });
            const reached = result.ok ? NotificationsNotifyMeResultV1Schema.safeParse(result.result).data : undefined;
            if (!result.ok) setProblem(resolveActionExecutionFailureMessage(result, t('morningBrief.sendFailed')) ?? t('morningBrief.sendFailed'));
            else if (reached?.deliveredChannels) onClose();
            else setProblem(t('morningBrief.sendFailed'));
        } catch (error) {
            setProblem(resolveWorkflowProblemPresentation(error).message);
        } finally {
            setPending(false);
        }
    }, [brief, lifetime, message, onClose, to]);
    const ready = to !== null && message.trim().length > 0;
    React.useEffect(() => {
        setChrome?.({ kind: 'card', header: 'question', title: t('morningBrief.sendTitle'), subtitle: t('morningBrief.sendBody'),
            footer: <ModalCardFooterActions note={null} phoneCancel cancel={{ onPress: onClose }} status={problem} statusTestID={`${TEST_ID}.status`} {...(problem ? { statusTone: 'danger' as const } : {})}>
                <RoundButton testID={`${TEST_ID}.send`} title={t('transcript.selection.send')} loading={pending} disabled={!ready || pending} onPress={() => void send()} />
            </ModalCardFooterActions> });
    }, [onClose, pending, problem, ready, send, setChrome]);
    return <ListPresentationProvider value="page" pageInsets="contained">
        <View style={[styles.body, { paddingHorizontal: gutter }]}>
            <ItemGroup surface="none" constrainToContentWidth={false}>
                <MorningBriefSendTo options={options} to={to} onChange={next => { setProblem(null); setTo(next); }}
                    failure={channels.result?.kind === 'failed' ? { message: resolveWorkflowProblemPresentation(channels.result.error).message, retry: channels.retry } : null} />
            </ItemGroup>
            <SurfaceCard padding="none" style={styles.paper}>
                <Text variant="meta" style={styles.quiet}>{t('morningBrief.sentText')}</Text>
                <MultiTextInput testID={`${TEST_ID}.message`} value={message} onChangeText={setMessage} accessibilityLabel={t('morningBrief.sentText')}
                    maxHeight={MESSAGE_MAX_HEIGHT_PX} paddingTop={0} paddingBottom={0} paddingLeft={0} paddingRight={0} />
            </SurfaceCard>
        </View>
    </ListPresentationProvider>;
}

const styles = StyleSheet.create((theme) => ({
    body: { paddingBottom: theme.space.s12, gap: theme.space.s12 },
    paper: { paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s12, gap: theme.space.s8 },
    quiet: { color: theme.colors.text.secondary },
}));
