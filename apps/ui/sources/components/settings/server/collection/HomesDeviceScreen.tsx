import * as React from 'react';
import { Platform } from 'react-native';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';

import { ConnectionStatusControl } from '@/components/navigation/ConnectionStatusControl';
import { settingRendersOnHost } from '@/components/settings/catalog/settingDeclarations';
import { homeAdministrationRuntimePath } from '@/components/settings/home/governance/homeAdministrationRoutes';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { LocalRelayRuntimeControlSection } from '@/components/settings/server/localControl/LocalRelayRuntimeControlSection';
import {
    PersonalHomeRuntimeControlSection,
    type PersonalHomeRuntimeControlOperations,
} from '@/components/settings/server/localControl/PersonalHomeRuntimeControlSection';
import { useLocalRelayRuntimeControl } from '@/components/settings/server/localControl/useLocalRelayRuntimeControl';
import { usePersonalHomeRuntimeOperations } from '@/components/settings/server/localControl/usePersonalHomeRuntimeOperations';
import { HomeDeviceApprovalSection } from '@/components/settings/server/sections/HomeDeviceApprovalSection';
import { SERVERS_SETTINGS } from '@/components/settings/server/serverSettings';
import { SettingRow } from '@/components/settings/shell/SettingRow';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon } from '@/components/ui/icons/Icon';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { useLocalSetting } from '@/sync/domains/state/storage';
import { findPersonalHomeBootstrapCompletedProfile, resolveServerProfileScopeId, type ServerProfile } from '@/sync/domains/server/serverProfiles';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { useHomesCollection } from './HomesCollection';

type LocalRuntimeSectionProps = Readonly<{
    controller?: ReturnType<typeof useLocalRelayRuntimeControl>;
    operations?: PersonalHomeRuntimeControlOperations;
    homeLabel?: string;
    onStatusChange?: (status: ReturnType<typeof useLocalRelayRuntimeControl>['status']) => void;
}>;

function OwnedLocalRuntimeSection(props: LocalRuntimeSectionProps) {
    const router = useRouter();
    const controller = useLocalRelayRuntimeControl();
    return <>
        <ServerLocalRuntimeControlSection {...props} controller={controller} />
        {controller.approval.approvalPending && controller.approval.approvalId && controller.actionServerId ? <ItemGroup>
            <ActionApprovalPendingNotice testID="device-runtime-approval" message={t('secrets.catalog.approvalPending')}
                onOpenApproval={() => router.pushRetainingCurrent(`/inbox/approvals/${encodeURIComponent(controller.approval.approvalId!)}?serverId=${encodeURIComponent(controller.actionServerId)}`)} />
        </ItemGroup> : null}
    </>;
}

/** The runtime this desktop runs: the Personal Home's controls when it is one, else the generic relay runtime's. */
export const ServerLocalRuntimeControlSection = React.memo(function ServerLocalRuntimeControlSection(props: LocalRuntimeSectionProps) {
    if (!props.controller) return <OwnedLocalRuntimeSection {...props} />;
    return props.controller.status?.purpose?.kind === 'personal-home' ? (
        <PersonalHomeRuntimeControlSection
            controller={props.controller}
            {...(props.onStatusChange ? { onStatusChange: props.onStatusChange } : {})}
            {...(props.operations ? { operations: props.operations } : {})}
            {...(props.homeLabel !== undefined ? { homeLabel: props.homeLabel } : {})}
        />
    ) : (
        <LocalRelayRuntimeControlSection
            controller={props.controller}
            {...(props.onStatusChange ? { onStatusChange: props.onStatusChange } : {})}
        />
    );
});

// Without a Personal Home receipt, this device's controls own signed-in Action admission.
function DeviceRuntimeControls({ profiles }: Readonly<{ profiles: readonly ServerProfile[] }>) {
    const router = useRouter();
    const { operations: deviceRuntimeOperations, searchApproval: runtimeApproval, approvalServerId } = usePersonalHomeRuntimeOperations({ profiles });
    return (
        <>
            <ServerLocalRuntimeControlSection operations={deviceRuntimeOperations} />
            {runtimeApproval.approvalPending && runtimeApproval.approvalId && approvalServerId ? <ItemGroup>
                <ActionApprovalPendingNotice testID="device-runtime-files-approval" message={t('secrets.catalog.approvalPending')}
                    onOpenApproval={() => router.pushRetainingCurrent(`/inbox/approvals/${encodeURIComponent(runtimeApproval.approvalId!)}?serverId=${encodeURIComponent(approvalServerId)}`)} />
            </ItemGroup> : null}
        </>
    );
}

/**
 * Settings → Homes → This device: how this device reaches its Homes — devices waiting for approval,
 * the connection it uses, and the Home runtime it runs itself (desktop app).
 */
export const HomesDeviceScreen = React.memo(function HomesDeviceScreen() {
    const router = useRouter();
    const { controller } = useHomesCollection();
    const homeApplicationCarrierEligibility = useLocalSetting('homeApplicationCarrierEligibility');
    const { setSetting } = useSettingActionFeedback();
    const [connectionDetailsExpanded, setConnectionDetailsExpanded] = React.useState(false);
    // The managed Personal Home this desktop runs is administered from its Home console (Runtime).
    const personalHomeProfile = React.useMemo(
        () => findPersonalHomeBootstrapCompletedProfile(controller.servers),
        [controller.servers],
    );

    return (
        <ItemList>
            <SettingsPageHeader description={t('addFlows.thisDeviceDescription')} />

            <HomeDeviceApprovalSection homes={controller.servers} />

            <ItemGroup
                title={t('server.page.connectionTitle')}
                description={t('server.page.connectionDescription')}
            >
                <SettingRow
                    testID="settings.server.standardOnly"
                    setting={SERVERS_SETTINGS.settings.standardOnly}
                    titleLines={0}
                    subtitleLines={0}
                    showChevron={false}
                    rightElement={<Switch
                        testID="settings.server.standardOnly.switch"
                        value={homeApplicationCarrierEligibility === 'standard_only'}
                        onValueChange={(enabled) => {
                            void setSetting(SERVERS_SETTINGS.settings.standardOnly, enabled);
                        }}
                    />}
                />
                {/* Realtime, machines, transport and diagnostics for the Home this device uses. */}
                <ExpandableItem
                    testID="settings.server.connectionDetails"
                    expanded={connectionDetailsExpanded}
                    onExpandedChange={setConnectionDetailsExpanded}
                    header={(state) => (
                        <Item
                            testID="settings.server.connectionDetails.header"
                            {...state.headerProps}
                            title={t('server.homes.connectionDetails')}
                        />
                    )}
                >
                    {connectionDetailsExpanded ? <ConnectionStatusControl variant="fullScreen" /> : null}
                </ExpandableItem>
            </ItemGroup>

            {settingRendersOnHost(SERVERS_SETTINGS.settings.accessMethod) ? (
                personalHomeProfile ? (
                    <ItemGroup title={t('settingsAgents.localControlTitle')}>
                        <Item
                            testID="settings.server.personalHomeConsole"
                            icon={<Icon name="hard-drives" />}
                            title={t('homeGovernance.runtime.hostedHere', { home: resolveHomeDisplayLabel(personalHomeProfile, personalHomeProfile.id) })}
                            subtitle={t('homeGovernance.runtime.hostedHereSubtitle')}
                            onPress={() => router.push(homeAdministrationRuntimePath(resolveServerProfileScopeId(personalHomeProfile)))}
                        />
                    </ItemGroup>
                ) : (
                    <DeviceRuntimeControls profiles={controller.servers} />
                )
            ) : Platform.OS === 'web' ? null : (
                <ItemGroup title={t('settingsAgents.localControlTitle')}>
                    <Item
                        testID="settings.server.localControl.desktopOnlyNotice"
                        title={t('settings.systemTaskBridgeUnavailable')}
                        showChevron={false}
                        mode="info"
                    />
                </ItemGroup>
            )}
        </ItemList>
    );
});
