import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { HappierTone } from '@happier-dev/plugin-ui/presentation';
import type { ReviewRoundEvidenceFactsV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import type { OpenedReviewListRow } from '@/sync/api/reviews/list';
import { projectHappierReviewGlance } from '@happier-dev/plugin-ui/components';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { reviewStateLabel } from './reviewStateLabel';

type ReviewRow = OpenedReviewListRow;
type AddressedRound = Readonly<{ facts: ReviewRoundEvidenceFactsV1; state: ReviewRow['state'] }>;

export type ReviewRowFact = Readonly<{
    label: string;
    tone: HappierTone;
    /** The fact is the Review's state word ("Couldn't finish", "Needs you"), so the row's byline does not repeat it. */
    saysState?: true;
}>;

const reviewGlanceWords = () => ({
    running: '', failed: t('reviewWalkthrough.collection.stateFailed'),
    noFindings: t('reviewWalkthrough.detail.glanceNoFindings'),
    partialNoFindings: t('reviewWalkthrough.detail.glancePartialNoFindings'),
    allDecided: t('reviewWalkthrough.detail.glanceAllDecided'),
    requestedFromYou: t('reviewWalkthrough.detail.requestedFromYou'),
    waitingForRequiredPerson: t('reviewWalkthrough.detail.glanceWaitingForRequired'),
    toDecide: (count: number) => t('reviewWalkthrough.detail.glanceToDecide', { count }),
});

/**
 * A row's one fact (lab list-home): what needs the person, else how the Review came out. A failed Review says so here,
 * with the failure glyph in the failed tone; a running one says so in its state word, so it adds nothing here, unless
 * it `waits` for the person (useReviewWaits). Amber
 * only when the person is needed. Every list of Reviews (the collection, Home, a Team's shared Reviews) reads its rows
 * through this.
 */
export function reviewRowFact(item: ReviewRow, waits = false, round?: AddressedRound): ReviewRowFact | null {
    if (round?.facts.changesRequested) return { label: t('reviewWalkthrough.detail.verdictChangesRequested'), tone: 'attention' };
    // An earlier round can say how it came out once its obligations are settled and its finding presence is known.
    if (round && round.facts.roundOrdinal !== item.currentRoundOrdinal) {
        const { hasFinding, hasOpenFinding, requiredRepliesSettled } = round.facts;
        if (hasOpenFinding) return { label: t('reviewWalkthrough.detail.glanceStillOpen'), tone: 'secondary' };
        const settled = hasOpenFinding === false && requiredRepliesSettled;
        const sentence = settled && hasFinding !== undefined ? projectHappierReviewGlance(undefined,
            { state: round.state, counts: { total: hasFinding ? 1 : 0, needsDecision: 0 } }, reviewGlanceWords())?.sentence : undefined;
        return sentence ? { label: sentence, tone: 'secondary' }
            : { label: reviewStateLabel(round.state), tone: 'secondary', saysState: true };
    }
    if (waits) return { label: t('inbox.needsYou'), tone: 'attention', saysState: true };
    const evidence = item.evidence;
    if (!item.needsYou.needsYou) {
        if (evidence?.kind === 'verified') return { label: t('settingsProviders.compatibility.verified'), tone: 'secondary' };
        if (evidence?.kind === 'changed') return { label: t('sessionWork.allResults.changed'), tone: 'secondary' };
    }
    if (evidence?.kind === 'unknown' || evidence?.kind === 'no_access') return null;
    const state = evidence ? ('outcome' in evidence ? evidence.outcome : 'running') : item.state;
    const glance = projectHappierReviewGlance(undefined, { ...item, state }, reviewGlanceWords());
    if (!glance?.sentence) return null;
    if (glance.tone === 'failed') return { label: glance.sentence, tone: 'danger', saysState: true };
    return { label: glance.sentence, tone: glance.tone === 'attention' ? 'attention' : 'secondary' };
}

/**
 * The fact as a row's meta line; nothing when the row has none. Core text with the status ink, so a Collection row and a
 * core list row (a Team's shared Reviews) draw it alike without a plugin UI environment. A failure keeps its semantic
 * glyph at every size (DESIGN.md "States are part of the design").
 */
export function ReviewRowFactText({ item, waits, suffix }: Readonly<{ item: ReviewRow; waits?: boolean; suffix?: string }>): React.ReactElement | null {
    const { theme } = useUnistyles();
    const fact = reviewRowFact(item, waits);
    if (!fact) return null;
    const color = fact.tone === 'attention' ? theme.colors.state.attention.textForeground
        : fact.tone === 'danger' ? theme.colors.state.danger.textForeground : theme.colors.text.secondary;
    const text = <Text variant="meta" style={[styles.text, { color }]} numberOfLines={1}>{suffix ? `${fact.label} · ${suffix}` : fact.label}</Text>;
    if (fact.tone !== 'danger') return text;
    return <View style={styles.failed}>
        <Icon name="warning" size={ICON_SIZE.xs} color={theme.colors.state.danger.foreground} />
        {text}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    failed: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, minWidth: 0 },
    text: { flexShrink: 1 },
}));
