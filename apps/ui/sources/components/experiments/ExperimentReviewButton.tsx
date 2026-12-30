import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { t } from '@/text';

import type { ExperimentTryReviewLinks } from './useExperimentReviews';

/** The way to somebody else's reading of a version: to ask for it, or, once there is a Review, its state, which opens that round. */
export type ExperimentReviewAction = Readonly<{ state: null; onPress: () => void }>
    | Readonly<{ state: Extract<ExperimentTryReviewLinks['review'], { kind: 'available' }>['state']; onPress: () => void }>;

export function ExperimentReviewButton(props: Readonly<{ action: ExperimentReviewAction; size: 'normal' | 'small'; style?: React.ComponentProps<typeof RoundButton>['style'] }>) {
    const { action: { state, onPress }, size, style } = props;
    const { theme } = useUnistyles();
    if (state === null) return <RoundButton testID="experiment-review" size={size} style={style} display={size === 'small' ? 'secondary' : undefined} title={t('experiments.review')} onPress={onPress} />;
    return (
        <RoundButton testID="experiment-review-state" size={size} style={style} display="secondary" title={t(`experiments.reviewState.${state}`)} onPress={onPress}
            leading={state === 'running' ? <ActivitySpinner size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
                : <Icon name={state === 'completed' ? 'check' : 'warning-circle'} size={ICON_SIZE.xs} color={theme.colors.text.secondary} />} />
    );
}
