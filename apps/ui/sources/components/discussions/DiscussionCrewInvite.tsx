import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Checkbox } from '@happier-dev/plugin-ui/components';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { AgentGlyphSlotMark } from '@/agents/registry/AgentIcon';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { SelectionCheckGlyph } from '@/components/ui/selection/SelectionCheckGlyph';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { DiscussionCrewInviteInput } from './draftDiscussionAgents';
import type { DiscussionCrewPickerMember } from './useDiscussionCrewPicker';

/** Why a member can't be asked here, or that it already can; a ready one says its job. */
function memberLine(member: DiscussionCrewPickerMember): string {
    if (member.state === 'cannotAnswer') return t(`session.collaboration.discussion.controls.crewCannotAnswer.${member.reason}`);
    if (member.state === 'invited') return t('session.collaboration.discussion.controls.crewAlreadyIn');
    return member.job;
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
    onInvite: (input: DiscussionCrewInviteInput) => void;
    onBack: () => void;
}>) {
    const { crew, members, chosen } = props;
    const { theme } = useUnistyles();
    // Everybody who can answer is ticked until the person unticks them, also members that arrive with the read.
    const [ticks, setTicks] = React.useState<Readonly<Record<string, boolean>>>({});
    const [startNow, setStartNow] = React.useState(props.startNow ?? false);
    const ticked = (member: DiscussionCrewPickerMember) => member.state === 'ready'
        && (ticks[member.crewRowId] ?? (chosen === null || chosen.length === 0 || chosen.includes(member.crewRowId)));
    const crewRowIds = members.filter(ticked).map(member => member.crewRowId);
    const editing = chosen !== null && chosen.length > 0;
    return <View testID="discussion-crew-invite" style={styles.root}>
        <ScrollView testID="discussion-crew-invite.scroll" style={styles.scroll} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {members.length > 0 ? <View>
            {members.map(member => {
                const on = ticked(member);
                const ready = member.state === 'ready';
                return <Item key={member.crewRowId} testID={`discussion-crew-invite.member.${member.crewRowId}`} density="compact" style={styles.row} accessoryMaxWidth="row"
                    title={member.name} subtitle={memberLine(member) || undefined} subtitleLines={2} showChevron={false}
                    accessibilityRole="checkbox" selected={on} selectedFill={false} disabled={!ready}
                    icon={<AgentGlyphSlotMark agentId={member.agentId} slotPx={20} />}
                    rightElement={ready ? <View style={styles.answers}>
                        <Text variant="meta" numberOfLines={1} style={styles.quiet}>{t('session.collaboration.discussion.participants.policyWhenAddressed')}</Text>
                        <SelectionCheckGlyph state={on ? 'checked' : 'unchecked'} />
                    </View> : undefined}
                    onPress={() => setTicks(current => ({ ...current, [member.crewRowId]: !on }))} />;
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
        <View style={styles.fact}>
            <Text variant="meta" style={[styles.quiet, styles.factLabel]}>{t('session.collaboration.discussion.controls.crewCanRead')}</Text>
            <Text variant="meta" style={styles.factValue}>{t('session.collaboration.discussion.controls.crewCanReadValue')}</Text>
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
                    onPress={() => props.onInvite({ crewId: crew.crewId, crewRowIds, startNow })} />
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
    note: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8 },
    noteText: { flex: 1, minWidth: 0 },
    fact: { flexDirection: 'row', gap: theme.space.s12, paddingTop: theme.space.s10, borderTopWidth: 1, borderTopColor: theme.colors.border.subtle },
    factLabel: { width: 98 },
    factValue: { flex: 1, minWidth: 0 },
    count: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    quiet: { color: theme.colors.text.secondary },
    failed: { gap: theme.space.s4, alignItems: 'flex-start' },
    foot: {
        flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s12, rowGap: theme.space.s10,
        padding: theme.space.s12, borderTopWidth: 1, borderTopColor: theme.colors.border.subtle,
    },
    actions: { flexDirection: 'row', gap: theme.space.s6, marginStart: 'auto' },
}));
