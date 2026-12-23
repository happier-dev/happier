import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { SystemTaskRunState } from '@/components/systemTasks/types';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { presentThisComputerConnection } from '@/components/settings/machines/localControl/thisComputerConnectionPresentation';
import { t } from '@/text';
import { PersonalHomeDiagnosticDetails } from '../setup/PersonalHomeDiagnosticDetails';
import type { NormalizedSetupDetail } from './personalHomeBootstrapTypes';

const styles = StyleSheet.create((theme) => ({
    root: {
        padding: theme.space.s16,
        paddingBottom: theme.space.s20,
        gap: theme.space.s10,
        backgroundColor: theme.colors.background.canvas,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border.default,
    },
    details: { width: '100%' },
}));

/**
 * Post-shell recovery for secondary Personal Home work such as profile completion or daemon
 * preparation. The usable Home stays released while the same controller operation is retried.
 */
export const PersonalHomeRecoveryStrip = React.memo(function PersonalHomeRecoveryStrip(props: Readonly<{
    kind: 'profile' | 'computer';
    pending?: boolean;
    activeTask?: SystemTaskRunState | null;
    detail?: NormalizedSetupDetail;
    onOpenDetails?: () => void;
    onRetry?: () => void;
    /** Set while this computer's Home is stopped: the strip says so and starts it. */
    onStartHome?: () => void;
}>) {
    const [detailsOpen, setDetailsOpen] = React.useState(false);
    // A failure that is a fact about this computer's daemon (another account, another Home…) reads
    // as the same localized sentence and action every surface uses; Details stays diagnostic only.
    const homeStopped = !props.pending && props.onStartHome != null;
    const computerPresentation = !props.pending && !homeStopped && props.kind === 'computer' && props.detail?.thisComputer
        ? presentThisComputerConnection(props.detail.thisComputer)
        : null;
    const message = props.pending
        ? props.kind === 'computer'
            ? t('personalHome.bootstrap.preparingComputerStatus')
            : t('personalHome.bootstrap.ensuringHomeStatus')
        : homeStopped
            ? t('personalHome.bootstrap.blocked.home_stopped')
        : computerPresentation
            ? computerPresentation.description
            : props.kind === 'computer'
                ? t('personalHome.bootstrap.computerRecoveryBody')
                : t('personalHome.bootstrap.profileRecoveryBody');
    const retryLabel = homeStopped ? t('personalHome.settings.startAction') : computerPresentation?.actionLabel ?? t('common.retry');
    const onAction = props.onStartHome ?? props.onRetry;
    const hasDetails = props.onOpenDetails != null || props.activeTask != null || props.detail != null;
    const openDetails = React.useCallback(() => {
        if (props.onOpenDetails) {
            props.onOpenDetails();
            return;
        }
        setDetailsOpen((value) => !value);
    }, [props.onOpenDetails]);
    return (
        <View
            testID={props.pending ? 'personal-home-bootstrap-pending-strip' : 'personal-home-recovery-strip'}
            accessibilityLiveRegion="polite"
            style={styles.root}
        >
            {/* The one shared inline notice (OWNER-UI-1115B A2): the sentence, Retry, and Details as a disclosure. */}
            <SurfaceStateCard
                size="line"
                kind={props.pending ? 'loading' : 'error'}
                title={message}
                {...(!props.pending && onAction ? { action: {
                    label: retryLabel,
                    onPress: onAction,
                    testID: 'personal-home-recovery-retry',
                } } : {})}
                {...(!props.pending && hasDetails ? { secondaryAction: {
                    label: t('common.details'),
                    onPress: openDetails,
                    testID: 'personal-home-recovery-details',
                    ...(props.onOpenDetails ? {} : { expanded: detailsOpen }),
                } } : {})}
            />
            {detailsOpen && (props.activeTask || props.detail) ? (
                <View testID="personal-home-recovery-details-panel" style={styles.details}>
                    <PersonalHomeDiagnosticDetails detail={props.detail} activeTask={props.activeTask} />
                </View>
            ) : null}
        </View>
    );
});
