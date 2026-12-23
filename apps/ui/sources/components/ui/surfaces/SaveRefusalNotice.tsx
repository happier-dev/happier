import * as React from 'react';

import { AttentionBanner, type AttentionBannerAction } from '@/components/ui/lists/AttentionBanner';
import { t } from '@/text';

/** Why an edit was not saved, above the edit it kept. A version saved elsewhere offers both ways on; anything else can retry. */
export function SaveRefusalNotice({ testID, title, description, details, conflict, onRetry }: Readonly<{
    testID: string;
    title: string;
    description?: string;
    details?: readonly string[];
    conflict?: Readonly<{ onKeepMine?: () => void; onShowTheirs: () => void }>;
    onRetry?: () => void;
}>) {
    const action: AttentionBannerAction | undefined = conflict
        ? conflict.onKeepMine && { label: t('crews.keepMine'), onPress: conflict.onKeepMine }
        : onRetry && { label: t('common.retry'), onPress: onRetry };
    return <AttentionBanner testID={testID} tone="danger" placement="inline" announce="alert" title={title}
        description={description} details={details} action={action}
        secondaryAction={conflict ? { label: t('crews.showTheirs'), onPress: conflict.onShowTheirs } : undefined} />;
}
