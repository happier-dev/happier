import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { ExternalSessionSharingAvailability } from '@/components/sessions/external/sharing/useExternalSessionSharingAvailability';
import { t } from '@/text';
import { formatShortRelativeTimeAt } from '@/utils/time/formatShortRelativeTime';
import type { ExactSessionSnapshotState } from './useExactSessionSnapshot';

/**
 * One truthful availability/action projection shared by named Access and
 * anonymous publication. It presents the existing external materialization
 * owner; it neither reconstructs progress nor starts a second workflow.
 */
export function SessionExternalSharingAvailabilitySection(props: Readonly<{
    snapshot: ExactSessionSnapshotState;
    availability: ExternalSessionSharingAvailability | null;
}>): React.ReactElement | null {
    const { theme } = useUnistyles();
    const { snapshot, availability } = props;

    if (snapshot.kind === 'loading') {
        return (
            <ItemGroup>
                <Item
                    testID="session-external-sharing-loading"
                    title={t('common.loading')}
                    loading
                    mode="info"
                    showChevron={false}
                />
            </ItemGroup>
        );
    }
    if (snapshot.kind === 'authorization_lost') {
        return (
            <ItemGroup>
                <Item
                    testID="session-external-sharing-authorization-lost"
                    title={t('errors.permissionDenied')}
                    subtitle={t('session.follow.accessLost')}
                    icon={<Icon name="lock" size={ICON_SIZE.lg} color={theme.colors.text.secondary} />}
                    mode="info"
                    showChevron={false}
                />
            </ItemGroup>
        );
    }
    if (snapshot.kind === 'unsupported') {
        return (
            <ItemGroup>
                <Item
                    testID="session-external-sharing-unsupported"
                    title={t('externalSessions.sharingTranscriptUnavailableTitle')}
                    subtitle={t('externalSessions.operationActionErrorUpgradeRequired')}
                    icon={<Icon name="cloud-slash" size={ICON_SIZE.lg} color={theme.colors.text.secondary} />}
                    mode="info"
                    showChevron={false}
                />
            </ItemGroup>
        );
    }
    if (snapshot.kind === 'unavailable' || !availability) {
        return (
            <ItemGroup>
                {/* The one shared inline notice (OWNER-UI-1115B A2): what failed, with Retry inline. */}
                <SurfaceStateCard
                    testID="session-external-sharing-failed"
                    size="line"
                    kind="error"
                    title={t('errors.operationFailed')}
                    accessibilitySemantics="alert"
                    action={{ label: t('common.retry'), onPress: snapshot.retry, testID: 'session-external-sharing-retry' }}
                />
            </ItemGroup>
        );
    }

    const { sharingPresentation } = availability;
    if (sharingPresentation.state === 'hosted') return null;

    const machineName = sharingPresentation.machineName ?? t('status.unknown');
    const { stoppedReason, checkImportStatusAgain } = availability;
    const continueImport = checkImportStatusAgain ?? availability.resumePartialImport;
    const canContinueImport = Boolean(checkImportStatusAgain) || availability.canResumePartialImport;
    const continueTitle = checkImportStatusAgain ? t('externalSessions.operationActionCheckAgain') : availability.resumeTitle;
    const readFailureReason = checkImportStatusAgain ? t('externalSessions.operationStatusOwnerReadFailed') : null;
    if (sharingPresentation.state === 'requires_persisted_import') {
        const subtitle = readFailureReason ?? availability.sourceMachineUnavailableReason ?? stoppedReason
            ?? t('externalSessions.sharingTranscriptOnMachine', { machine: machineName });
        // A prerequisite, said once with its one action: where the transcript is, then the button that
        // brings it into Happier. The statement is information; only the button acts. After a stop the
        // statement says why, and the button continues that import: a second one cannot start beside it.
        const actionTitle = stoppedReason === null ? t('externalSessions.operationTitleMaterialize') : continueTitle;
        return (
            <ItemGroup>
                <Item
                    testID="session-external-sharing-materialize-row"
                    title={subtitle}
                    titleLines={2}
                    subtitle={t('externalSessions.sharingVisibleAfterImport')}
                    icon={<Icon name="cloud-arrow-up" size={ICON_SIZE.lg} color={theme.colors.text.secondary} />}
                    mode="info"
                    showChevron={false}
                    bottomElementInset="text"
                    bottomElementOutsidePressable
                    bottomElement={<View style={styles.action}><RoundButton
                        testID="session-external-sharing-materialize"
                        size="small"
                        display="secondary"
                        title={actionTitle}
                        loading={availability.materializeInFlight || availability.continueImportInFlight}
                        disabled={stoppedReason === null ? !availability.canStartMaterialization : !canContinueImport}
                        onPress={stoppedReason === null ? availability.startMaterialization : continueImport}
                        accessibilityLabel={`${actionTitle}. ${subtitle}`}
                    /></View>}
                />
            </ItemGroup>
        );
    }
    if (sharingPresentation.state === 'import_incomplete') {
        const { materializeInFlight, canResumePartialImport, continueImportInFlight } = availability;
        const title = materializeInFlight ? t('externalSessions.operationTitleMaterialize')
            : canContinueImport ? continueTitle
                : t('externalSessions.sharingImportIncomplete');
        const cause = materializeInFlight ? null
            : readFailureReason ?? (canResumePartialImport
                ? stoppedReason ?? t('externalSessions.sharingImportIncomplete')
                : availability.sourceMachineUnavailableReason ?? stoppedReason ?? t('externalSessions.sharingActionAwaitingAvailability'));
        return (
            <ItemGroup>
                <Item
                    testID="session-external-sharing-resume"
                    title={title}
                    subtitle={[cause, t('externalSessions.sharingVisibleAfterImport')].filter(Boolean).join(' ')}
                    icon={<Icon name="cloud-arrow-up" size={ICON_SIZE.lg} color={theme.colors.text.secondary} />}
                    loading={materializeInFlight || continueImportInFlight}
                    disabled={!canContinueImport || materializeInFlight || continueImportInFlight}
                    onPress={canContinueImport ? continueImport : undefined}
                    mode={canContinueImport ? undefined : 'info'}
                    showChevron={false}
                />
            </ItemGroup>
        );
    }
    if (sharingPresentation.state === 'shared_snapshot_stale') {
        const staleAt = sharingPresentation.materializedThroughSourceAt;
        const updateTitle = stoppedReason === null ? t('externalSessions.sharingUpdateSharedCopy') : continueTitle;
        const updateSubtitle = stoppedReason === null ? availability.updateSharedCopySubtitle
            : readFailureReason ?? availability.sourceMachineUnavailableReason ?? stoppedReason;
        return (
            <ItemGroup>
                {staleAt !== null ? (
                    <Item
                        testID="session-external-sharing-stale"
                        title={t('externalSessions.sharingSharedUpTo', {
                            time: formatShortRelativeTimeAt(staleAt, availability.sharingPresentationNowMs),
                        })}
                        icon={<Icon name="clock" size={ICON_SIZE.lg} color={theme.colors.text.secondary} />}
                        mode="info"
                        showChevron={false}
                    />
                ) : null}
                <Item
                    testID="session-external-sharing-update"
                    title={updateTitle}
                    subtitle={updateSubtitle}
                    icon={<Icon name="arrow-clockwise" size={ICON_SIZE.lg} color={theme.colors.text.secondary} />}
                    loading={availability.materializeInFlight || availability.continueImportInFlight}
                    disabled={stoppedReason === null ? !availability.canStartMaterialization : !canContinueImport}
                    onPress={stoppedReason === null ? availability.startMaterialization : continueImport}
                    showChevron={false}
                    accessibilityLabel={`${updateTitle}. ${updateSubtitle}`}
                />
            </ItemGroup>
        );
    }
    return (
        <ItemGroup>
            <Item
                testID="session-external-sharing-transcript-unavailable"
                title={t('externalSessions.sharingTranscriptUnavailableTitle')}
                subtitle={t('externalSessions.sharingTranscriptUnavailable')}
                icon={<Icon name="cloud-slash" size={ICON_SIZE.lg} color={theme.colors.text.secondary} />}
                mode="info"
                showChevron={false}
            />
        </ItemGroup>
    );
}

const styles = StyleSheet.create((theme) => ({
    action: { flexDirection: 'row', paddingTop: theme.space.s8 },
}));
