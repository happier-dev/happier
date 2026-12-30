import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_MENU_ROW_METRICS } from '@happier-dev/plugin-ui/presentation';
import type { LeveledSettingIdV1, LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { discussionFailureLabel } from '@/components/discussions/discussionFailureLabel';
import { useOpenDiscussion } from '@/components/discussions/useOpenDiscussion';
import { useScopedHomeEndpointStatus } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { teamReadFailureLabel } from '@/components/settings/teams/teamMutationPresentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import type { LeveledSettingState } from '@/hooks/settings/useLeveledSetting';
import { askAboutLeveledSetting, useWhoCanChangeLeveledSetting } from '@/hooks/settings/useLeveledSettingAsk';
import { useOpenExternalUrl } from '@/hooks/ui/useOpenExternalUrl';
import { t } from '@/text';

import { LeveledSettingPlacesContext } from './leveledSettingPlaces';
import type { LeveledSettingWords } from './leveledSettingWords';

type Contact = ReturnType<typeof useWhoCanChangeLeveledSetting>;
type Recipient = NonNullable<Extract<Contact, { kind: 'team' }>['recipient']>;
type Outcome = Awaited<ReturnType<typeof askAboutLeveledSetting>>;
type Refused = Pick<Extract<Outcome, { kind: 'failed' }>, 'failure' | 'retry'> & Readonly<{ text: string }>;
type Asked = Readonly<{ teamId: string; serverId: string; name: string; outcome: Exclude<Outcome, { kind: 'failed' }> }>;

export type LeveledSettingAsk = Readonly<{
    contact: Contact;
    asked: Asked | null;
    toggle: (recipient: Recipient) => void;
    box: Readonly<{
        serverId: string;
        to: Recipient;
        message: string;
        sending: boolean;
        refusal: Refused['failure'] | null;
        settled: boolean;
        write: React.Dispatch<React.SetStateAction<string | null>>;
        send: () => Promise<void>;
        cancel: () => void;
    }> | null;
}>;

/**
 * Asking whoever can change a value the Team fixed. It lives with the setting's row, so what was written and that it
 * was sent stay while the sheets close and open; who can change it is looked up only while they are open.
 */
export function useLeveledSettingAsk<Id extends LeveledSettingIdV1>(input: Readonly<{
    state: LeveledSettingState<Id>;
    title: string;
    words: LeveledSettingWords<LeveledSettingValueV1<Id>>;
    /** Your own choice that waits: the question names it. */
    mine: LeveledSettingValueV1<Id> | undefined;
    open: boolean;
}>): LeveledSettingAsk {
    const { mine, open, state, title, words } = input;
    const { counts, team = null } = state;
    const { openTeam } = React.useContext(LeveledSettingPlacesContext);
    const enabled = open && counts.lock !== null && !(counts.source === 'team' && openTeam);
    const contact = useWhoCanChangeLeveledSetting({ scope: team?.scope ?? null, teamId: team?.teamId ?? null, decision: counts, enabled });
    const [to, setTo] = React.useState<Recipient | null>(null);
    const [text, setText] = React.useState<string | null>(null);
    const [sending, setSending] = React.useState(false);
    const [refused, setRefused] = React.useState<Refused | null>(null);
    const [asked, setAsked] = React.useState<Asked | null>(null);
    const suggested = mine === undefined ? t('leveledSettings.ask.choose') : t('leveledSettings.ask.chooseValue', { value: words.field(mine) });
    const message = text ?? suggested;
    const send = async () => {
        if (!team || !to || sending || !message.trim()) return;
        setSending(true);
        // The same words again finish the same question; other words are another one.
        const again = refused?.text === message ? refused.retry : undefined;
        setRefused(null);
        const outcome: Outcome = await (again ? again() : askAboutLeveledSetting({ scope: team.scope, teamId: team.teamId, settingId: team.settingId, recipient: to,
            message: { title: counts.lock ? `${title} · ${counts.lock.organization}` : title, text: message.trim() } }))
            .catch((): Outcome => ({ kind: 'failed', failure: { kind: 'failed', errorCode: 'action_failed' } }));
        setSending(false);
        if (outcome.kind === 'failed') return setRefused({ failure: outcome.failure, retry: outcome.retry, text: message });
        setAsked({ teamId: team.teamId, serverId: team.scope.serverId, name: to.name, outcome });
        setTo(null);
    };
    return {
        contact,
        asked: asked && asked.teamId === team?.teamId ? asked : null,
        toggle: (recipient: Recipient) => setTo(current => current ? null : recipient),
        box: open && to && to.teamId === team?.teamId && counts.lock ? {
            serverId: team.scope.serverId, to, message, sending, refusal: refused?.failure ?? null,
            // It may have arrived, so the words stay as they were sent.
            settled: refused?.failure.errorCode === 'outcome_unknown',
            write: setText, send, cancel: () => setTo(null),
        } : null,
    };
}

/** What a person who can't change a fixed value may do: ask somebody by name, or get help where the company says. */
export function LeveledSettingAskAction(props: Readonly<{ testID: string; ask: LeveledSettingAsk; organization: string }>) {
    const { ask: { asked, contact, toggle }, testID } = props;
    if (asked) return <AskedLine testID={testID} asked={asked} />;
    switch (contact.kind) {
        // Its place is kept, so nothing moves when the name is there.
        case 'loading': return <View testID={`${testID}.ask.loading`} accessibilityLabel={t('common.loading')} style={styles.waiting} />;
        case 'failed': return <LeveledSettingFailureLine testID={`${testID}.ask.failed`} title={t('leveledSettings.ask.unknown')}
            reason={teamReadFailureLabel(contact.failure)} action={{ label: t('leveledSettings.ask.again'), onPress: () => { void contact.retry(); } }} />;
        case 'company': return contact.supportUrl ? <CompanySupport testID={testID} url={contact.supportUrl} /> : null;
        case 'team': {
            const { recipient } = contact;
            return recipient ? <RoundButton testID={`${testID}.ask`} size="small" display="secondary" expanded={props.ask.box !== null}
                title={t('leveledSettings.ask.name', { name: recipient.name })} onPress={() => toggle(recipient)} />
                : <Text testID={`${testID}.ask.nobody`} variant="body" style={styles.quiet}>{t('leveledSettings.ask.nobody', { name: props.organization })}</Text>;
        }
        case 'unavailable': return null;
    }
}

/** A failure on the text's own edge: below a row, in its answer and in the box. */
export function LeveledSettingFailureLine(props: Readonly<Pick<React.ComponentProps<typeof SurfaceStateCard>, 'testID' | 'title' | 'reason' | 'action'>>) {
    return <View style={styles.failure}><SurfaceStateCard {...props} kind="error" size="line" lineDensity="menu" /></View>;
}

function CompanySupport(props: Readonly<{ testID: string; url: string }>) {
    const [, open] = useOpenExternalUrl(props.url);
    return <RoundButton testID={`${props.testID}.support`} size="small" display="secondary" title={t('organizationPolicy.support')} onPress={open} />;
}

function AskedLine(props: Readonly<{ testID: string; asked: Asked }>) {
    const { theme } = useUnistyles();
    const { asked: { name, outcome, serverId }, testID } = props;
    const router = useRouter();
    const { onLeave } = React.useContext(LeveledSettingPlacesContext);
    const { openDiscussion } = useOpenDiscussion({ address: { serverId: outcome.kind === 'sent' ? outcome.discussion.serverId : serverId }, observeActiveKey: false });
    const sent = outcome.kind === 'sent';
    return <View style={styles.asked}>
        <View style={styles.askedIcon}><Icon name={sent ? 'check' : 'clock'} size={15} color={theme.colors.text.secondary} /></View>
        <View style={styles.askedFlow}>
            <View testID={`${testID}.asked`} accessibilityLiveRegion="polite" style={styles.askedWords}>
                <Text variant="body" style={styles.quiet}>{sent ? t('leveledSettings.ask.has', { name }) : t('leveledSettings.ask.approval')}</Text>
            </View>
            <RoundButton testID={`${testID}.asked.open`} size="small" display="ghost" style={styles.askedOpen} title={sent ? t('leveledSettings.ask.open') : t('common.open')} onPress={() => {
                onLeave?.();
                if (outcome.kind === 'sent') openDiscussion(outcome.discussion.discussionId, null, outcome.firstMessageId);
                else router.push(buildApprovalHref(outcome.artifactId, serverId));
            }} />
        </View>
    </View>;
}

/** The question as it will be sent, to read and change first. */
export function LeveledSettingAskBox(props: Readonly<{ testID: string; box: NonNullable<LeveledSettingAsk['box']> }>) {
    const { box, testID } = props;
    const { hint, name } = box.to;
    // A question sent while the Home is away waits for it and then goes by itself.
    const waiting = useScopedHomeEndpointStatus(box.serverId) === 'offline' && box.sending;
    const label = t('leveledSettings.ask.to', { name: hint ? `${name} (${hint})` : name });
    return <View testID={`${testID}.askBox`} style={styles.box}>
        <FieldItem label={<Text variant="body" style={styles.to}>{label}</Text>}>
            <FieldTextInput testID={`${testID}.askBox.text`} value={box.message} onChangeText={box.write} accessibilityLabel={label}
                multiline minLines={2} growWithText autoFocus editable={!box.sending && !box.settled} />
        </FieldItem>
        {box.refusal ? <View style={styles.refusal}><LeveledSettingFailureLine testID={`${testID}.askBox.failed`} title={discussionFailureLabel(box.refusal.errorCode)} /></View> : null}
        {waiting ? <Text testID={`${testID}.askBox.waiting`} variant="body" accessibilityLiveRegion="polite" style={[styles.quiet, styles.refusal]}>{t('leveledSettings.ask.away')}</Text> : null}
        <View style={styles.actions}>
            <RoundButton testID={`${testID}.askBox.cancel`} size="small" display="ghost" title={t('common.cancel')} disabled={box.sending} onPress={box.cancel} />
            <RoundButton testID={`${testID}.askBox.send`} size="small" title={box.refusal ? t('leveledSettings.ask.again') : t('common.send')} loading={box.sending}
                disabled={!box.message.trim()} onPress={() => { void box.send(); }} />
        </View>
    </View>;
}

/** What a small button without a face keeps before its words: its padding and its border. */
const GHOST_INSET_PX = 11;

const styles = StyleSheet.create((theme) => ({
    waiting: { height: 28 },
    quiet: { flexShrink: 1, color: theme.colors.text.secondary },
    asked: { maxWidth: '100%', flexDirection: 'row', gap: 7 },
    askedFlow: { flexShrink: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s8 + GHOST_INSET_PX, rowGap: theme.space.s4 },
    // The icon and one line of the words are as high as the button beside them.
    askedIcon: { height: 30, justifyContent: 'center' },
    askedWords: { maxWidth: '100%', paddingVertical: theme.space.s6 },
    // On a line of its own the button starts with its words at the words above it.
    askedOpen: { marginLeft: -GHOST_INSET_PX },
    box: { maxWidth: 520, marginBottom: theme.space.s16, borderRadius: 13, paddingVertical: theme.space.s12, paddingHorizontal: 14, backgroundColor: theme.colors.surface.inset },
    to: { color: theme.colors.text.primary, marginBottom: theme.space.s8 },
    failure: { flexShrink: 1, marginHorizontal: -HAPPIER_MENU_ROW_METRICS.paddingHorizontalPx },
    refusal: { marginTop: theme.space.s8 },
    actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: theme.space.s8, marginTop: theme.space.s10 },
}));
