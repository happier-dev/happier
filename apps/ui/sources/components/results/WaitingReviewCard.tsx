import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { InboxRelativeTime } from '@/components/inbox/InboxRelativeTime';
import { InboxWorkRow } from '@/components/inbox/InboxWorkRow';
import { OverviewRowCard } from '@/components/sessions/companion/overview/OverviewGroup';
import { Icon } from '@/components/ui/icons/Icon';

import type { WaitingReview } from './useFinishedReviews';

/** A Review that needs the person, under Needs you of an Overview: what it asks, and the way to it. */
export const WaitingReviewCard = React.memo(function WaitingReviewCard({ review, testID }: Readonly<{ review: WaitingReview; testID: string }>) {
    const router = useRouter();
    const { theme } = useUnistyles();
    return (
        <OverviewRowCard>
            <InboxWorkRow testID={testID} narrow title={review.title} accessibilityLabel={review.label} facts={review.facts} mark={<Icon name={review.icon} size={18} />}
                time={<InboxRelativeTime timestamp={review.at} />} onPress={() => router.push(review.route as never)}
                trailingAccessory={<Icon name="caret-right" size={15} color={theme.colors.text.primary} />} />
        </OverviewRowCard>
    );
});
