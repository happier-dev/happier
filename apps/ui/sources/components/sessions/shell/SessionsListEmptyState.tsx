import * as React from 'react';
import { useNewSessionEntryRouter as useRouter } from '@/components/sessions/new/navigation/newSessionEntry';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { useOpenUnscopedExternalSessionsBrowse } from '@/components/appShell/destinations/useCompactAppDestinations';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SessionGettingStartedSummary } from '@/components/sessions/guidance/SessionGettingStartedSummary';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { buildMachineAddHref } from '@/components/settings/machines/collection/machineCollectionModel';

import type { SessionGettingStartedDecisionKind } from '@/components/sessions/guidance/gettingStartedModel';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useTabBarNewSessionPress } from '@/components/ui/navigation/TabBarNewSessionButton';

type SessionsListEmptyStateKind = Extract<
    SessionGettingStartedDecisionKind,
    'create_session' | 'connect_machine' | 'start_daemon' | 'select_session'
>;

type SessionsListEmptyStateProps = Readonly<{
    kind: SessionsListEmptyStateKind;
    targetLabel: string;
    surface?: 'default' | 'sidebar';
}>;

export function SessionsListEmptyState(props: SessionsListEmptyStateProps) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const startNewSession = useTabBarNewSessionPress();

    const handleOpenSetup = React.useCallback(() => {
        router.push(buildMachineAddHref({ path: 'thisComputer' }) as never);
    }, [router]);
    const handleBrowse = useOpenUnscopedExternalSessionsBrowse();
    // The empty list's two ways forward (lab A-empty): one bordered New session, and under it the quiet Browse link
    // with its destination's glyph. A ghost or bare primary on the column's plane draws no button at all (U10 D8).
    const browseLink = handleBrowse ? (
        <RoundButton testID="sessions-empty-state-earlier-sessions" size="small" display="inverted" textStyle={Typography.default()}
            leading={<Icon name="folder-open" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
            title={t('externalSessions.browseOpenExisting')} onPress={handleBrowse} />
    ) : null;
    if (props.kind === 'connect_machine') {
        return (
            <View testID="sessions-empty-state-list" style={{ paddingTop: theme.space.s12 }}>
                <View testID={`session-getting-started-kind-${props.kind}`} style={{ width: 0, height: 0, overflow: 'hidden' }} />
                <SurfaceStateCard
                    testID="sessions-empty-state-first-run"
                    kind="empty"
                    size="pane"
                    scene="firstRun"
                    title={t('sessionsList.emptyState.title')}
                    reason={t('sessionsList.emptyState.firstRunLine')}
                    action={{
                        testID: 'sessions-empty-state-first-run-action',
                        label: t('commandPalette.commands.newSessionTitle'),
                        onPress: startNewSession,
                        invitation: false,
                    }}
                    actionFooter={browseLink}
                />
            </View>
        );
    }

    return (
        <View testID="sessions-empty-state-list" style={{ paddingTop: theme.space.s12 }}>
            <View testID={`session-getting-started-kind-${props.kind}`} style={{ width: 0, height: 0, overflow: 'hidden' }} />
            {props.surface === 'sidebar' ? (
                <SessionGettingStartedSummary
                    testID="sessions-empty-state-summary"
                    titleTestID="sessions-empty-state-title"
                    descriptionTestID="sessions-empty-state-description"
                    kind={props.kind}
                    targetLabel={props.targetLabel}
                    surface="sidebar"
                />
            ) : (
                <SessionGettingStartedSummary
                    testID="sessions-empty-state-summary"
                    titleTestID="sessions-empty-state-title"
                    descriptionTestID="sessions-empty-state-description"
                    kind={props.kind}
                    targetLabel={props.targetLabel}
                />
            )}

            <View style={{ alignItems: 'center', gap: theme.space.s8 }}>
                <RoundButton testID="sessions-empty-state-new-session" size="small" display="secondary" title={t('commandPalette.commands.newSessionTitle')} onPress={startNewSession} />
                {browseLink}
            </View>

            {props.kind === 'start_daemon' ? (
                <ItemGroup>
                    <Item
                        testID="sessions-empty-state-open-setup"
                        title={t('setupOnboarding.openSetupAction')}
                        subtitle={t('sessionsList.emptyState.reconnectMachineActionSubtitle')}
                        icon={<Icon name="desktop" size={20} color={theme.colors.text.secondary} />}
                        onPress={handleOpenSetup}
                    />
                </ItemGroup>
            ) : null}
        </View>
    );
}
