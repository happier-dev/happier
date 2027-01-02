import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { CommunityIndexCreatorProfileV1, RegistryItemSummaryV1 } from '@happier-dev/protocol/registries';
import { formatHappierCapabilityCount } from '@happier-dev/plugin-ui/presentation';

import { Avatar } from '@/components/ui/avatar/Avatar';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { openExternalUrlWithFeedback } from '@/hooks/ui/useOpenExternalUrl';
import { StoreVerifiedBadge } from '../catalog/StoreVerifiedBadge';

/**
 * One engagement toggle the listing's own Home answered for this viewer (Like, Follow). `onPress` returns the
 * mutation's promise, so each button's own pressable holds its pending state until that mutation settles.
 */
export type StoreListingToggle = Readonly<{
    on: boolean;
    disabled: boolean;
    onPress: () => Promise<void>;
}>;

const AVATAR_SIZE = 20;

const shownCount = (count: number) => ({ count, shown: formatHappierCapabilityCount(count) });

const styles = StyleSheet.create(theme => ({
    row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s12, rowGap: theme.space.s8 },
    identity: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, flexShrink: 1 },
    name: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, flexShrink: 1 },
    counts: { color: theme.colors.text.secondary },
}));

/**
 * A Community listing's flat byline (lab sharing-store-client-review-1205 › store:detail): the creator's
 * avatar, name and Verified seal as one identity, Follow as its sibling button (never inside the identity),
 * then the index's quiet adoption counts. The public Like count sits on the Like button beside Use when that button
 * is shown, and here otherwise, so it never depends on this viewer's private engagement read.
 */
export function StoreListingByline(props: Readonly<{
    summary: Pick<RegistryItemSummaryV1, 'publisher' | 'adoption'>;
    follow: StoreListingToggle | null;
    creatorProfile?: CommunityIndexCreatorProfileV1;
    /** False while the Like button beside Use carries the count. */
    showLikes: boolean;
    /** Asks again for this viewer's own Like and Follow after they couldn't be read. */
    onRetryEngagement?: (() => void) | null;
}>): React.ReactElement | null {
    const { publisher, adoption } = props.summary;
    if (!publisher && !adoption && !props.onRetryEngagement) return null;
    const quiet = adoption ? [
        t('capabilities.store.community.listing.uses', shownCount(adoption.uses)),
        t('capabilities.store.community.listing.followers', shownCount(adoption.followers)),
        ...(props.showLikes ? [t('capabilities.store.community.listing.likes', shownCount(adoption.likes))] : []),
    ].join(' · ') : null;
    const { creatorProfile, follow } = props;
    const identity = publisher ? <>
        <Avatar id={publisher.accountId ?? publisher.name} monogram={publisher.name} size={AVATAR_SIZE}
            imageUrl={creatorProfile?.avatarUrl} />
        <View style={styles.name}>
            <Text variant="body" emphasis="semiBold" numberOfLines={1}>{publisher.name}</Text>
            <StoreVerifiedBadge publisher={publisher} testID="store.listing.byline.verified" />
        </View>
    </> : null;
    return (
        <View style={styles.row} testID="store.listing.byline">
            {identity ? <View testID="store.listing.byline.identity">
                {creatorProfile ? (
                    <Pressable style={styles.identity} accessibilityRole="link" testID="store.listing.byline.profile"
                        onPress={() => { void openExternalUrlWithFeedback(creatorProfile.profileUrl); }}>
                        {identity}
                    </Pressable>
                ) : <View style={styles.identity}>{identity}</View>}
            </View> : null}
            {follow ? (
                <RoundButton
                    testID="store.listing.follow"
                    size="small"
                    display="secondary"
                    title={follow.on ? t('session.follow.following') : t('session.follow.follow')}
                    selected={follow.on}
                    disabled={follow.disabled}
                    action={follow.onPress}
                />
            ) : null}
            {quiet ? <Text variant="meta" style={styles.counts}>{quiet}</Text> : null}
            {props.onRetryEngagement ? <View style={styles.name}>
                <Text variant="meta" style={styles.counts}>{t('capabilities.store.community.listing.engagementUnread')}</Text>
                <TextLinkButton label={t('common.retry')} size="meta" onPress={props.onRetryEngagement}
                    testID="store.listing.engagement.retry" />
            </View> : null}
        </View>
    );
}

/**
 * The Like toggle beside Use: a heart that fills while liked. Its label is the index's public Like count, so the
 * count is also the button's accessible name; the pressed state says whether this viewer likes it.
 */
export function StoreListingLikeButton(props: Readonly<{ like: StoreListingToggle; likes: number | null }>): React.ReactElement {
    const { theme } = useUnistyles();
    const { like } = props;
    return (
        <RoundButton
            testID="store.listing.like"
            size="normal"
            display="secondary"
            leading={<Icon name="heart" size={ICON_SIZE.sm} weight={like.on ? 'fill' : 'regular'}
                color={like.on ? theme.colors.text.primary : theme.colors.text.secondary} />}
            title={props.likes == null ? t('capabilities.store.community.listing.like')
                : t('capabilities.store.community.listing.likes', shownCount(props.likes))}
            selected={like.on}
            disabled={like.disabled}
            action={like.onPress}
        />
    );
}
