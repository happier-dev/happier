import * as React from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Checkbox } from '@happier-dev/plugin-ui/components';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { AgentGlyphSlotMark } from '@/agents/registry/AgentIcon';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SessionStartFact, SessionStartFacts } from '@/components/sessions/new/SessionStartFacts';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SelectionCheckGlyph } from '@/components/ui/selection/SelectionCheckGlyph';
import { useSurfaceStateSize } from '@/components/ui/surfaces/surfaceStateSize';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { crewAnswerPolicyLabel } from './discussionAnswerPolicyLabels';

import type { CrewAnswerPolicy, DiscussionCrewInviteInput } from './draftDiscussionAgents';
import type { DiscussionCrewPickerMember, useDiscussionCrewPicker } from './useDiscussionCrewPicker';

/** Why a member can't be asked here, or that it already can; a ready one says what it does here. */
function memberLine(member: DiscussionCrewPickerMember, policy: CrewAnswerPolicy): string {
    if (member.state === 'cannotAnswer') return t(`session.collaboration.discussion.controls.crewCannotAnswer.${member.reason}`);
    if (member.state === 'invited') return t('session.collaboration.discussion.controls.crewAlreadyIn');
    return policy === 'reads_only' ? t('session.collaboration.discussion.controls.crewReadsAlong') : member.job || t('session.collaboration.discussion.controls.crewAnswersBody');
}

/**
 * A chosen Crew, in place of the invite list (Discussions lab, “Bring in the Crew, start no one”): its members, how each
 * answers, and that inviting starts nobody unless the person says so. The window's own header names the step. Within the
 * window's height only the members and facts scroll; what will happen and the button that does it stay in view.
 */
export function DiscussionCrewInvite(props: Readonly<{
    crew: Readonly<{ crewId: string; name: string }>;
    members: readonly DiscussionCrewPickerMember[];
    pending: boolean;
    failed: boolean;
    onRetry: () => void;
    /** Members this draft already holds; null for a Discussion that exists, where all that can answer start ticked. */
    chosen: readonly string[] | null;
    /** The draft's earlier answer to when they start. */
    startNow?: boolean;
    /** How the draft's members answer; one it doesn't name answers when addressed. */
    answerPolicies?: DiscussionCrewInviteInput['answerPolicies'];
    groupStartPreviews: ReturnType<typeof useDiscussionCrewPicker>['groupStartPreviews'];
    /** Whether the first member starts as the Discussion's default responder; absent where this person can't set one. */
    defaultResponder?: boolean;
    onChooseComputer: () => void;
    onInvite: (input: DiscussionCrewInviteInput) => void;
    onBack: () => void;
}>) {
    const { crew, members, chosen } = props;
    const { theme } = useUnistyles();
    const phone = useSurfaceStateSize() === 'phone';
    // Everybody who can answer is ticked until the person unticks them, also members that arrive with the read.
    const [ticks, setTicks] = React.useState<Readonly<Record<string, boolean>>>({});
    const [startNow, setStartNow] = React.useState(props.startNow ?? false);
    const ticked = (member: DiscussionCrewPickerMember) => member.state === 'ready'
        && (ticks[member.crewRowId] ?? (chosen === null || chosen.length === 0 || chosen.includes(member.crewRowId)));
    const crewRowIds = members.filter(ticked).map(member => member.crewRowId);
    const [policies, setPolicies] = React.useState(props.answerPolicies ?? {});
    const policyOf = (member: DiscussionCrewPickerMember) => policies[member.crewRowId] ?? 'when_addressed';
    // The Crew's lead comes first. One that only reads can't answer for the others, so the switch waits until it answers again.
    const responder = props.defaultResponder === undefined ? undefined : members.find(ticked);
    const [answersByDefault, setAnswersByDefault] = React.useState(props.defaultResponder ?? false);
    const responderAnswers = responder !== undefined && policyOf(responder) === 'when_addressed';
    const starts = React.useMemo(() => props.groupStartPreviews(new Set(crewRowIds)), [props.groupStartPreviews, crewRowIds.join()]);
    const editing = chosen !== null && chosen.length > 0;
    return <View testID="discussion-crew-invite" style={styles.root}>
        <ScrollView testID="discussion-crew-invite.scroll" style={styles.scroll} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {members.length > 0 ? <View>
            {members.map(member => {
                const on = ticked(member);
                const ready = member.state === 'ready';
                const toggle = () => setTicks(current => ({ ...current, [member.crewRowId]: !on }));
                const answers = on ? <SegmentedTabBar<CrewAnswerPolicy> testIDPrefix={`discussion-crew-invite.policy.${member.crewRowId}`} compact role="radiogroup" segmentSizing="content"
                    accessibilityLabel={t('session.collaboration.discussion.controls.crewHowItTakesPart', { name: member.name })}
                    activeTabId={policyOf(member)} onSelectTab={policy => setPolicies(current => ({ ...current, [member.crewRowId]: policy }))}
                    tabs={[{ id: 'reads_only', label: crewAnswerPolicyLabel('reads_only') },
                        { id: 'when_addressed', label: crewAnswerPolicyLabel('when_addressed') }]} /> : null;
                return <View key={member.crewRowId}><Item testID={`discussion-crew-invite.member.${member.crewRowId}`} density="compact" style={styles.row} accessoryMaxWidth="row"
                    title={member.name} subtitle={memberLine(member, policyOf(member))} subtitleLines={2} showChevron={false}
                    rightElementOutsidePressable
                    accessibilityRole="checkbox" selected={on} selectedFill={false} disabled={!ready}
                    icon={<AgentGlyphSlotMark agentId={member.agentId} slotPx={20} />}
                    rightElement={ready ? <View style={styles.answers}>
                        {phone ? null : answers}
                        {/* The row is the checkbox; its mark takes the same press beside the row's own control. */}
                        <Pressable accessible={false} tabIndex={-1} onPress={toggle} hitSlop={10}><SelectionCheckGlyph state={on ? 'checked' : 'unchecked'} /></Pressable>
                    </View> : undefined}
                    onPress={toggle} />
                    {/* A phone has no room beside the text; the tick keeps its place at the row's end. */}
                    {phone && answers ? <View style={styles.answersBelow}>{answers}</View> : null}
                </View>;
            })}
        </View> : props.failed ? <View style={styles.failed}>
            <Text variant="meta">{t('crews.loadFailed')}</Text>
            <TextLinkButton label={t('common.retry')} onPress={props.onRetry} />
        </View> : <Text variant="meta" style={styles.quiet}>{t(props.pending ? 'common.loading' : 'session.collaboration.discussion.controls.whoEmpty')}</Text>}
        <View style={styles.note}>
            <Icon name="clock" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
            <Text variant="meta" style={styles.noteText}>{startNow ? t('session.collaboration.discussion.controls.crewStartsNow') : <>
                <Text variant="meta" emphasis="semiBold">{t('session.collaboration.discussion.controls.crewNothingStarts')}</Text>
                {' '}{t('session.collaboration.discussion.controls.crewNothingStartsBody')}
            </>}</Text>
        </View>
        <CorePluginUiPresentationScope>
            <Checkbox testID="discussion-crew-invite.start-now" checked={startNow} onChange={setStartNow}
                label={t('session.collaboration.discussion.controls.crewStartNow')} />
        </CorePluginUiPresentationScope>
        {responder ? <View style={[styles.responder, styles.section]}>
            <View style={styles.responderText}>
                <Text>{joinHappierFacts(t('session.collaboration.discussion.controls.defaultResponder'), responder.name)}</Text>
                <Text variant="meta" style={styles.quiet}>{t('session.collaboration.discussion.controls.crewDefaultBody', { name: responder.name })}</Text>
            </View>
            <Switch testID="discussion-crew-invite.default-responder" value={answersByDefault && responderAnswers} disabled={!responderAnswers}
                onValueChange={setAnswersByDefault}
                accessibilityLabel={joinHappierFacts(t('session.collaboration.discussion.controls.defaultResponder'), responder.name)} />
        </View> : null}
        <View style={[styles.facts, styles.section]}>
            <SessionStartFacts {...starts} onChooseComputer={props.onChooseComputer} testID="discussion-crew-invite" />
            <SessionStartFact label={t('session.collaboration.discussion.controls.crewCanRead')}>
                <Text variant="meta">{t('session.collaboration.discussion.controls.crewCanReadValue')}</Text>
            </SessionStartFact>
        </View>
        </ScrollView>
        <View style={styles.foot}>
            <View style={styles.count}>
                <Icon name="clock" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                <Text variant="meta" style={styles.quiet}>{joinHappierFacts(t('session.collaboration.discussion.controls.crewAgents', { count: crewRowIds.length }),
                    t(startNow ? 'session.collaboration.discussion.controls.crewAllStart' : 'session.collaboration.discussion.controls.crewNoneStart'))}</Text>
            </View>
            <View style={styles.actions}>
                <RoundButton testID="discussion-crew-invite.back" size="small" display="secondary" title={t('common.back')} onPress={props.onBack} />
                <RoundButton testID="discussion-crew-invite.invite" size="small" disabled={crewRowIds.length === 0 && !editing}
                    title={editing ? t('common.done') : t('session.collaboration.discussion.controls.crewInvite', { count: crewRowIds.length })}
                    onPress={() => props.onInvite({ crewId: crew.crewId, crewRowIds, startNow, answerPolicies: policies,
                        ...(responder && answersByDefault && responderAnswers ? { defaultResponderRowId: responder.crewRowId } : {}) })} />
            </View>
        </View>
    </View>;
}

const styles = StyleSheet.create(theme => ({
    root: { flexShrink: 1, minHeight: 0 },
    scroll: { flexGrow: 0, flexShrink: 1 },
    body: { padding: theme.space.s12, gap: theme.space.s10 },
    // The names stand on the step's own edge; only the pointer's fill reaches past it.
    row: { paddingHorizontal: theme.space.s8, marginHorizontal: -theme.space.s8 },
    answers: { flexDirection: 'row', flexShrink: 0, alignItems: 'center', gap: theme.space.s10 },
    // Under the member's name: its mark (20) and the row's gap before the text.
    answersBelow: { alignItems: 'flex-start', paddingStart: 22, paddingBottom: theme.space.s6 },
    note: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8 },
    noteText: { flex: 1, minWidth: 0 },
    section: { paddingTop: theme.space.s10, borderTopWidth: 1, borderTopColor: theme.colors.border.subtle },
    responder: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s12 },
    responderText: { flex: 1, minWidth: 0, gap: theme.space.s4 },
    facts: { gap: theme.space.s10 },
    count: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    quiet: { color: theme.colors.text.secondary },
    failed: { gap: theme.space.s4, alignItems: 'flex-start' },
    foot: {
        flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s12, rowGap: theme.space.s10,
        padding: theme.space.s12, borderTopWidth: 1, borderTopColor: theme.colors.border.subtle,
    },
    actions: { flexDirection: 'row', gap: theme.space.s6, marginStart: 'auto' },
}));
