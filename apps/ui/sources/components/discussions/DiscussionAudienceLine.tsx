import * as React from 'react';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import { describeDiscussionAudience, type DiscussionReviewedAudience } from './discussionAudience';
import { discussionFailureLabel } from './discussionFailureLabel';

export function DiscussionAudienceLine({ audience, viewerAccountId, onRetry, testID, readersSaid }: Readonly<{
    audience: DiscussionReviewedAudience;
    viewerAccountId: string;
    onRetry: () => void;
    testID: string;
    /** The surface already says who can read it, so only whether the Home can too is left to say. */
    readersSaid?: boolean;
}>) {
    if (audience.status === 'ready') {
        const homeReadable = audience.preview.homeReadable ? t('session.collaboration.discussion.reviewedAudience.homeReadable') : undefined;
        if (readersSaid && !homeReadable) return null;
        return <SurfaceStateCard testID={testID} size="line" kind="empty" iconName="eye" accessibilitySemantics="status"
            title={readersSaid && homeReadable ? homeReadable : describeDiscussionAudience(audience.preview, viewerAccountId)}
            reason={readersSaid ? undefined : homeReadable} />;
    }
    if (audience.status === 'unavailable') {
        // Nobody can post there, so asking again changes nothing.
        const closed = audience.errorCode === 'discussion_archived' || audience.errorCode === 'discussion_publication_read_only';
        return <SurfaceStateCard testID={`${testID}-unavailable`} size="line" kind="warning" accessibilitySemantics="status"
            title={closed ? discussionFailureLabel(audience.errorCode) : t('session.collaboration.discussion.reviewedAudience.unavailable')}
            action={closed ? undefined : { testID: `${testID}-retry`, label: t('common.retry'), onPress: onRetry }} />;
    }
    return null;
}
