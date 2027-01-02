import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import type { ReviewRoundStateV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';

import { hasAgentIconMark } from '@/agents/catalog/catalog';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';
import { formatRelativeTimeShort } from '@/utils/time/formatShortRelativeTime';

import { reviewStateLabel } from '../list/reviewStateLabel';

/** Who read exactly which version, and how it ended. */
export type ReviewedEdition = Readonly<{
    version: number;
    state: ReviewRoundStateV1;
    /** When it ended, or began while it runs. */
    at: number;
    readers: readonly Readonly<{ name: string; agentId: string | null }>[];
    /** `null` while the count isn't known. */
    findings: number | null;
    /** What of it the person hasn't left as it is. */
    open: number | null;
    /** Something said about these same words is still open, also where this reading didn't say it. */
    stillOpen?: boolean;
}>;

export type ReviewedEditionAction = Readonly<{ label: string; testID: string; onPress: () => void; busy?: boolean; disabled?: boolean; quiet?: boolean }>;

const readersOf = (edition: ReviewedEdition) => joinList(edition.readers.map(reader => reader.name)) || t('reviewWalkthrough.detail.unnamedVerifier');

/** The mark's words in a list row, where the version is one fact among others. */
export function reviewedEditionFact(edition: ReviewedEdition, shownVersion: number): string {
    const name = readersOf(edition);
    const { state, version, findings } = edition;
    if (state === 'running') return t('documentReview.reading', { name, version, count: Math.max(1, edition.readers.length) });
    // A check that broke off never counts as one: the version keeps no "Checked by".
    if (state === 'failed' || state === 'cancelled') return `${t('documentReview.readOf', { name, version })} · ${reviewStateLabel(state)}`;
    if (version !== shownVersion) return t('documentReview.nobodyChecked', { version: shownVersion });
    return [t('documentReview.checked', { name, version }), state === 'partial' ? reviewStateLabel(state) : null,
        findings === null ? null : findings === 0 ? t('documentReview.nothingFound') : t('reviewWalkthrough.detail.findingsCount', { count: findings })]
        .filter(Boolean).join(' · ');
}

/** The same check under the version it is about, or under one it isn't about. */
export function reviewedEditionWords(edition: ReviewedEdition | null, shownVersion: number, unsure = false): Readonly<{ title: string; detail: string | null }> {
    if (!edition && unsure) return { title: t('documentReview.freshReader'), detail: null };
    if (!edition) return { title: t('documentReview.nobodyYet'), detail: t('documentReview.freshReader') };
    const name = readersOf(edition);
    const { state, version, findings, open, stillOpen } = edition;
    if (state === 'running') return {
        title: t('documentReview.reading', { name, version, count: Math.max(1, edition.readers.length) }), detail: t('documentReview.readingHint') };
    if (state === 'failed' || state === 'cancelled') return { title: t('documentReview.readOf', { name, version }), detail: reviewStateLabel(state) };
    if (version !== shownVersion) return { title: t('documentReview.notThisOne', { name, version }), detail: t('documentReview.freshReader') };
    const when = t('documentReview.inVersion', { version, age: formatRelativeTimeShort(edition.at, Date.now()) });
    return {
        title: findings === null ? t('documentReview.checked', { name, version })
            : open ? t('documentReview.found', { name, count: open })
                : stillOpen ? t('reviewWalkthrough.detail.glanceStillOpen')
                    : findings === 0 ? t('documentReview.nothingToAdd', { name }) : t('documentReview.nothingElse'),
        detail: state === 'partial' ? `${when} · ${reviewStateLabel(state)}` : when,
    };
}

/**
 * Who read a saved version and what came of it (agents-at-work lab, story 6): one line under the text, with the one step
 * that is left; a version made after the last reading says so. All results draws the same mark as a `row`.
 */
export function ReviewedEditionLine(props: Readonly<{
    /** `null`: nobody has read any version yet. */
    edition: ReviewedEdition | null;
    /** A Review couldn't be opened here, so nobody can say that no one has read it. */
    unsure?: boolean;
    /** The version on screen. */
    shownVersion: number;
    /** `row`: the mark alone, inside a list row that has its own way in. */
    presentation?: 'line' | 'row';
    action?: ReviewedEditionAction | null;
    /** Opens the Review it stands for. */
    onOpen?: () => void;
    testID?: string;
}>): React.ReactElement | null {
    const { theme } = useUnistyles();
    const { edition, action } = props;
    const testID = props.testID ?? 'reviewed-edition';
    const row = props.presentation === 'row';
    const size = row ? ICON_SIZE.sm : ICON_SIZE.md;
    const marks = edition?.readers.filter(reader => reader.agentId !== null && hasAgentIconMark(reader.agentId, theme)) ?? [];
    const lead = edition?.state === 'running' ? <ActivitySpinner size={size} color={theme.colors.text.secondary} />
        : marks.length > 0 ? marks.map(reader => <AgentIcon key={reader.agentId} agentId={reader.agentId!} size={size} />)
            : <Icon name="user-circle" size={size} color={theme.colors.text.secondary} />;
    if (row) return edition ? (
        <View testID={testID} style={styles.row}>
            {edition.version === props.shownVersion || edition.state === 'running' ? lead : <Icon name="circle-dashed" size={size} color={theme.colors.text.tertiary} />}
            <Text variant="meta" numberOfLines={1} style={styles.rowText}>{reviewedEditionFact(edition, props.shownVersion)}</Text>
        </View>
    ) : null;
    const { title, detail } = reviewedEditionWords(edition, props.shownVersion, props.unsure);
    const words = <>
        <Text testID={`${testID}.title`} variant="label" emphasis="semiBold" style={styles.title}>
            {title}
            {/* The way in follows the last word, also where the words take two lines. */}
            {props.onOpen ? <View style={styles.caret}><Icon name="caret-right" size={ICON_SIZE.xs} color={theme.colors.text.tertiary} /></View> : null}
        </Text>
        {detail === null ? null : <Text testID={`${testID}.detail`} variant="body" style={styles.detail}>{detail}</Text>}
    </>;
    return (
        <View testID={testID} style={styles.line}>
            <View style={styles.marks}>{lead}</View>
            {props.onOpen ? (
                <HappierPressable testID={`${testID}:open`} accessibilityRole="link" accessibilityLabel={detail === null ? title : `${title}. ${detail}`} accessibilityHint={t('documentReview.open')}
                    onPress={props.onOpen} style={styles.words}>{words}</HappierPressable>
            ) : <View style={styles.words}>{words}</View>}
            {action ? <RoundButton testID={action.testID} size="small" display={action.quiet ? 'inverted' : 'secondary'} title={action.label}
                loading={action.busy} disabled={action.disabled} onPress={action.onPress}
                {...(action.quiet ? { textStyle: { color: theme.colors.text.secondary } } : {})} /> : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    line: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s12,
        paddingTop: theme.space.s12,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border.subtle,
    },
    marks: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    words: { flex: 1, minWidth: 0 },
    title: { color: theme.colors.text.primary },
    caret: { marginStart: theme.space.s4, verticalAlign: 'middle' },
    detail: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, minWidth: 0 },
    rowText: { flexShrink: 1, minWidth: 0, color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
}));
