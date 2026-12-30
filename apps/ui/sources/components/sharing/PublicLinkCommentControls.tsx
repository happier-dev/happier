import * as React from 'react';
import { DEFAULT_PUBLIC_SHARE_COMMENT_VISIBILITY_V1, type PublicShareCommentSettingsV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';

import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { t } from '@/text';

type CommentMode = NonNullable<PublicShareCommentSettingsV1['commentMode']>;
type CommentVisibility = NonNullable<PublicShareCommentSettingsV1['commentVisibility']>;

/** What guests get of the comments under these settings, in one sentence for "What guests see". */
export function describePublicLinkComments(settings: PublicShareCommentSettingsV1): string {
    if ((settings.commentMode ?? 'off') === 'off') return t('shareSheet.publicLink.comments.offDescription');
    return t((settings.commentVisibility ?? DEFAULT_PUBLIC_SHARE_COMMENT_VISIBILITY_V1) === 'everyone'
        ? 'shareSheet.publicLink.comments.everyoneDescription' : 'shareSheet.publicLink.comments.ownAndRepliesDescription');
}

/** Who may comment through a link and what guests see, chosen before it exists and changed the same way after. */
export function PublicLinkCommentControls(props: Readonly<{
    idPrefix: string;
    settings: PublicShareCommentSettingsV1;
    /** Called with the one setting that changed. */
    onChange: (change: PublicShareCommentSettingsV1) => void;
    disabled?: boolean;
}>): React.ReactElement {
    const { idPrefix, disabled, onChange } = props;
    const mode = props.settings.commentMode ?? 'off';
    const visibility = props.settings.commentVisibility ?? DEFAULT_PUBLIC_SHARE_COMMENT_VISIBILITY_V1;
    return <>
        <SegmentedChoiceItem<CommentMode> testID={`${idPrefix}-comments`} testIDPrefix={`${idPrefix}-comments`}
            presentation="flow" title={t('shareSheet.publicLink.comments.title')} disabled={disabled}
            options={[
                { id: 'off', label: t('shareSheet.publicLink.comments.off'), description: t('shareSheet.publicLink.comments.offDescription') },
                { id: 'view_only', label: t('shareSheet.publicLink.comments.viewOnly'), description: t('shareSheet.publicLink.comments.viewOnlyDescription') },
                { id: 'open', label: t('shareSheet.publicLink.comments.open'), description: t('shareSheet.publicLink.comments.openDescription') },
            ]}
            value={mode} onChange={next => { if (next !== mode) onChange({ commentMode: next }); }} />
        {mode !== 'off' ? <SegmentedChoiceItem<CommentVisibility> testID={`${idPrefix}-guests-see`} testIDPrefix={`${idPrefix}-guests-see`}
            presentation="flow" title={t('shareSheet.publicLink.comments.guestsSee')} disabled={disabled}
            options={[
                { id: 'own_and_replies', label: t('shareSheet.publicLink.comments.ownAndReplies') },
                { id: 'everyone', label: t('shareSheet.publicLink.comments.everyone') },
            ]}
            value={visibility} onChange={next => { if (next !== visibility) onChange({ commentVisibility: next }); }} /> : null}
    </>;
}
