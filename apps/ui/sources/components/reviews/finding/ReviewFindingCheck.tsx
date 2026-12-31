import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ImageWell } from '@/components/ui/media/ImageWell';
import { useMediaStage } from '@/components/ui/media/stage/useMediaStage';
import { LabelledWords } from '@/components/ui/text/LabelledWords';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { ReviewFindingCheckPictureView, ReviewFindingCheckView } from '../detail/reviewFindingCheckWords';

/** "Really tried" on a finding's row; only a recorded step carries the check mark. */
export function ReviewFindingCheckWord({ check, rowId }: Readonly<{ check: ReviewFindingCheckView; rowId: string }>) {
    const { theme } = useUnistyles();
    return <View testID={`review-finding-check:${rowId}`} style={styles.word}>
        {check.kind === 'tried' && check.evidence.kind === 'tryIt' ? <Icon name="check" size={ICON_SIZE.xs} color={theme.colors.text.secondary} /> : null}
        <Text variant="meta" numberOfLines={1} style={styles.quiet}>{check.word}</Text>
    </View>;
}

/** How a finding is known: what was done, what it showed, then the reviewer's own words about it. */
export function ReviewFindingCheck({ check, picture, children }: React.PropsWithChildren<Readonly<{ check: ReviewFindingCheckView; picture?: React.ReactNode }>>) {
    const { theme } = useUnistyles();
    const evidence = check.kind === 'tried' ? check.evidence : null;
    const { said, expected, observed } = evidence?.kind === 'tryIt' ? { said: evidence.step.title, expected: evidence.step.expected, observed: evidence.step.observed }
        : { said: evidence?.summary, expected: evidence?.expected, observed: evidence?.observed };
    return <View testID="review-finding-check" style={styles.check}>
        <View style={styles.glyph}><Icon name={evidence === null ? 'eye' : evidence.kind === 'tryIt' ? 'globe' : 'flask'} size={ICON_SIZE.md} color={theme.colors.text.primary} /></View>
        <View style={styles.words}>
            <View>
                <Text variant="body" emphasis="medium">{check.lead}</Text>
                {said ? <Text variant="body" selectable style={styles.quiet}>{said}</Text> : null}
            </View>
            {expected && observed ? <View style={styles.results}>
                <LabelledWords label={t('reviewWalkthrough.detail.tryIt.expected')} words={expected} style={styles.result} />
                <LabelledWords label={t('reviewWalkthrough.detail.checks.cameOut')} words={observed} style={styles.result} emphasized />
            </View> : null}
            {picture}
            {children}
        </View>
    </View>;
}

/** What came out, as the reviewer saw it: it fills the top of a card, and stands in its own proportions on the page. */
export function ReviewFindingCheckPicture({ picture, role }: Readonly<{ picture: ReviewFindingCheckPictureView; role: 'lead' | 'page' }>) {
    const stage = useMediaStage();
    const originRef = React.useRef<View | null>(null);
    const { title, source, width, height } = picture;
    const proportions = width / height;
    return <View testID="review-finding-check:picture" style={role === 'lead' ? styles.lead
        : [styles.page, { aspectRatio: proportions, maxWidth: Math.min(PICTURE_MAX_WIDTH_PX, PICTURE_MAX_HEIGHT_PX * proportions) }]}>
        <ImageWell kind="image" layout="slot" title={title} source={source} alphaCapable={false} originRef={originRef}
            onOpenStage={() => stage.open([{ kind: 'image', title, source, originRef }], 0)} testID="review-finding-check:picture-image" />
    </View>;
}

/** Lab 10-4: beside the words, never the page's width; a phone's tall screenshot stays in view. */
const PICTURE_MAX_WIDTH_PX = 380;
const PICTURE_MAX_HEIGHT_PX = 390;

const styles = StyleSheet.create((theme) => ({
    word: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, flexShrink: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary, flexShrink: 1 },
    check: { flexDirection: 'row', gap: theme.space.s10 },
    glyph: { paddingTop: theme.space.s2 },
    words: { flex: 1, minWidth: 0, gap: theme.space.s10 },
    // Side by side while both have room for a few words, else one above the other.
    results: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s12 },
    // On a phone's card the words must stay in view under it.
    lead: { flexGrow: 1, flexShrink: 0, minHeight: 184, maxHeight: { xs: 390, md: undefined }, flexDirection: 'row' },
    page: { width: '100%', borderRadius: 12, overflow: 'hidden' },
    result: { flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0 },
}));
