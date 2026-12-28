import { usePageCreateButton } from '@/components/navigation/mobile/chrome/usePageCreateButton';
import * as React from 'react';
import { View } from 'react-native';
import { Redirect, usePathname, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useUnistyles } from 'react-native-unistyles';

import { EmptyState } from '@/components/ui/empty/EmptyState';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { AccessEndpointSettingsSection } from '@/components/settings/server/accessEndpoints/AccessEndpointSettingsSection';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { SettingRow, useSettingRevealRequested } from '@/components/settings/shell/SettingRow';
import { SystemTaskProgressCard } from '@/components/systemTasks/SystemTaskProgressCard';
import { useSystemTaskSnapshot } from '@/components/systemTasks/useSystemTaskSnapshot';
import { readLatestSystemTaskPrompt } from '@/components/systemTasks/prompts/readLatestSystemTaskPrompt';
import { useSshSystemTaskPromptModals } from '@/components/systemTasks/ssh/useSshSystemTaskPromptModals';
import { resolveSystemTaskFailureMessage } from '@/components/systemTasks/resolveSystemTaskFailureMessage';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Modal } from '@/modal';
import { refreshRemoteHostCatalog } from '@/sync/engine/settings/remoteHostCatalogEngine';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';
import type { RemoteHost } from '@/sync/domains/remoteHosts/remoteHostModel';

import { REMOTE_HOSTS_SETTINGS } from '../remoteHostsSettings';
import { TrustedHostKeysSection } from '../TrustedHostKeysSection';
import {
    RemoteHostsCollectionProvider,
    useRemoteHostsCollection,
    useRemoteHostsCollectionController,
    useRemoteHostsGates,
    type RemoteHostsGates,
    type RemoteHostsCollectionController,
} from './remoteHostsCollectionController';
import { remoteHostsUnavailableTitle, type RemoteHostsAvailability } from './remoteHostsAvailability';
import { useCollectionDraftTitle } from '@/components/ui/lists/collection/CollectionDraftTitle';
import {
    REMOTE_HOSTS_ACCESS_ROUTE,
    readLastVisitedRemoteHostId,
    resolveRemoteHostsLandingHref,
    resolveSelectedRemoteHostsEntry,
} from './remoteHostsRoutes';
import { CollectionDraftRow, CollectionList, collectionListStyles } from '@/components/ui/lists/collection/CollectionList';
import { HappierCollectionListMark, useHappierCollectionIndexView } from '@happier-dev/plugin-ui/presentation';

function openHref(router: ReturnType<typeof useRouter>, href: string, replace: boolean, tag: string) {
    if (replace) {
        const result = runGuardedNavigation(() => router.replace(href as never));
        if (result !== true) fireAndForget(result, { tag });
    } else {
        router.push(href as never);
    }
}

function hostTargetLine(host: RemoteHost): string {
    return typeof host.ssh.port === 'number' && Number.isFinite(host.ssh.port)
        ? `${host.ssh.target} · ${t('settings.remoteHostsPortLine', { port: host.ssh.port })}`
        : host.ssh.target;
}

/**
 * The Remote hosts collection's shell state: the page this device shows when it cannot manage remote
 * hosts, else the one collection owner (hosts, their tasks, tunnels and relay access) around the
 * rail and pages.
 */
export const RemoteHostsCollectionRoot = React.memo(function RemoteHostsCollectionRoot(props: Readonly<{ children: React.ReactNode }>) {
    const gates = useRemoteHostsGates();
    if (gates.availability !== 'available') return <RemoteHostsUnavailablePage availability={gates.availability} />;
    return <RemoteHostsCollectionMounted gates={gates}>{props.children}</RemoteHostsCollectionMounted>;
});

const RemoteHostsCollectionMounted = React.memo(function RemoteHostsCollectionMounted(props: Readonly<{
    gates: RemoteHostsGates;
    children: React.ReactNode;
}>) {
    const controller = useRemoteHostsCollectionController(props.gates);
    return <RemoteHostsCollectionProvider value={controller}>{props.children}</RemoteHostsCollectionProvider>;
});

const RemoteHostsUnavailablePage = React.memo(function RemoteHostsUnavailablePage(props: Readonly<{
    availability: Exclude<RemoteHostsAvailability, 'available'>;
}>) {
    const desktopOnly = props.availability === 'desktopOnly';
    // The whole page is the state: what remote hosts are for stays in the header, the reason takes the page.
    return (
        <ItemList>
            <SettingsPageHeader description={t('settingsRemoteHostsPage.pageDescription')} />
            <EmptyState
                testID={desktopOnly ? 'settings.remoteHosts.desktopOnly' : 'settings.remoteHosts.managementDisabled'}
                layout="page"
                scene={desktopOnly ? 'handoff' : 'notAllowed'}
                title={remoteHostsUnavailableTitle(props.availability)}
                subtitle={t(desktopOnly ? 'settings.remoteHostsDesktopOnlySubtitle' : 'settings.remoteHostsManagementDisabledSubtitle')}
            />
        </ItemList>
    );
});

/** A running host task (bootstrap, tunnel, maintenance): above whichever page is open, since it outlives it. */
export const RemoteHostsActiveTask = React.memo(function RemoteHostsActiveTask() {
    const { activeTask, maintenanceTasks, runner, forgetMaintenanceTask, cancelTask, sshTunnelControl } = useRemoteHostsCollection();
    if (!activeTask && maintenanceTasks.length === 0 && !sshTunnelControl.stopErrorMessage) return null;
    return (
        <View style={{ paddingHorizontal: 16, paddingTop: 12 }}>
            {activeTask ? <SystemTaskProgressCard snapshot={activeTask.snapshot} onCancel={activeTask.cancel} title={activeTask.title} /> : null}
            {maintenanceTasks.map(task => (
                <RemoteHostMaintenanceTask key={task.taskId} task={task} runner={runner}
                    onFinish={forgetMaintenanceTask} onCancel={cancelTask} />
            ))}
            {sshTunnelControl.stopErrorMessage ? (
                <SurfaceStateCard testID="settings.remoteHosts.tunnel.error" kind="error" size="line"
                    title={t('settings.remoteHostsSshTunnelGroupTitle')} reason={sshTunnelControl.stopErrorMessage}
                    accessibilitySemantics="alert" />
            ) : null}
        </View>
    );
});

const RemoteHostMaintenanceTask = React.memo(function RemoteHostMaintenanceTask(props: Readonly<{
    task: RemoteHostsCollectionController['maintenanceTasks'][number];
    runner: RemoteHostsCollectionController['runner'];
    onFinish(taskId: string): void;
    onCancel(taskId: string): void;
}>) {
    const { task: { taskId, action, title, hostName }, runner, onFinish, onCancel } = props;
    const snapshot = useSystemTaskSnapshot(runner, taskId);
    useSshSystemTaskPromptModals({ runner, taskId, snapshot, prompt: readLatestSystemTaskPrompt(snapshot), hostName });
    const result = snapshot?.result;
    React.useEffect(() => {
        if (!result) return;
        try {
            if (result.ok) {
                Modal.alert(t('common.success'), action === 'testConnection' ? t('settings.remoteHostsConnectionSucceeded') : title);
            } else {
                Modal.alert(t('common.error'), resolveSystemTaskFailureMessage(result.error) ?? t('settings.remoteHostsConnectionFailed'));
            }
        } finally {
            onFinish(taskId);
        }
    }, [action, onFinish, result, taskId, title]);
    return snapshot && !result ? <SystemTaskProgressCard snapshot={snapshot} onCancel={() => onCancel(taskId)} title={`${title} · ${hostName}`} /> : null;
});

/** The collection's "+": the page's own add-host action, lent to the phone bar's "+" while the page is in front. */
function useAddRemoteHostButton(replace: boolean): React.ReactElement | null {
    const router = useRouter();
    const collection = useRemoteHostsCollection();
    return usePageCreateButton({ label: t('settings.remoteHostsAddHost'), testID: 'settings.remoteHosts.add',
        onPress: () => { void collection.openHost(null, href => replace ? router.replace(href as never) : router.push(href as never)); } });
}

/** The rail's "+": the same list also draws as the page, whose header owns the button there. */
const AddRemoteHostRailAction = React.memo(function AddRemoteHostRailAction(props: Readonly<{ replace: boolean }>) {
    return useAddRemoteHostButton(props.replace);
});

/**
 * The saved hosts, most recently used first, then this device's keys and connections. `rail` is the
 * list beside the open page (rows replace it); `page` is the same list as the index where no rail
 * shows (rows push). Adding is the last row of the list and the "+" of the rail.
 */
export const RemoteHostsCollectionList = React.memo(function RemoteHostsCollectionList(props: Readonly<{ variant: 'rail' | 'page' }>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const pathname = usePathname();
    const { hosts, openHost, catalogComplete } = useRemoteHostsCollection();
    const rail = props.variant === 'rail';
    const selected = rail ? resolveSelectedRemoteHostsEntry(pathname) : null;
    const onDetailRoute = resolveSelectedRemoteHostsEntry(pathname) !== null;

    const hostRows = hosts.map((host) => (
        <Item
            rowRole="catalogRow"
            key={host.id}
            testID={`settings.remoteHosts.hostRow.${host.id}`}
            title={host.name}
            subtitle={hostTargetLine(host)}
            icon={(
                <HappierCollectionListMark rowRole="catalogRow">
                    <Icon name="desktop" size={20} color={theme.colors.text.secondary} />
                </HappierCollectionListMark>
            )}
            selected={rail ? selected?.kind === 'host' && selected.hostId === host.id : undefined}
            density={rail ? 'compact' : undefined}
            showChevron={!rail}
            pressableStyle={rail ? collectionListStyles.row : undefined}
            onPress={() => { void openHost(host.id, href => rail && onDetailRoute ? router.replace(href as never) : router.push(href as never)); }}
        />
    ));
    const accessRow = (
        <Item
            rowRole="catalogRow"
            testID="settings.remoteHosts.accessRow"
            title={t('settingsRemoteHostsPage.accessTitle')}
            subtitle={t('settingsRemoteHostsPage.accessRowSubtitle')}
            icon={(
                <HappierCollectionListMark rowRole="catalogRow">
                    <Icon name="key" size={20} color={theme.colors.text.secondary} />
                </HappierCollectionListMark>
            )}
            selected={rail ? selected?.kind === 'access' : undefined}
            density={rail ? 'compact' : undefined}
            showChevron={!rail}
            pressableStyle={rail ? collectionListStyles.row : undefined}
            onPress={() => openHref(router, REMOTE_HOSTS_ACCESS_ROUTE, rail && onDetailRoute, 'RemoteHostsCollectionList.access')}
        />
    );

    if (!rail) {
        return (
            <>
                <ItemGroup
                    title={t('settingsRemoteHostsPage.savedHostsSection')}
                    description={hosts.length > 0 ? t('settingsRemoteHostsPage.savedHostsDescription') : undefined}
                >
                    {hostRows}
                    <SettingRow
                        testID="settings.remoteHosts.addHost"
                        setting={REMOTE_HOSTS_SETTINGS.settings.addHost}
                        onPress={() => { void openHost(null, href => router.push(href as never)); }}
                    />
                </ItemGroup>
                <ItemGroup>{accessRow}</ItemGroup>
            </>
        );
    }

    return (
        <CollectionList
            testID="settings.remoteHosts.rail"
            title={t('settings.remoteHostsTitle')}
            count={catalogComplete ? hosts.length : undefined}
            headerAction={<AddRemoteHostRailAction replace={onDetailRoute} />}
        >
            {selected?.kind === 'new' ? <RemoteHostDraftRow /> : null}
            {hostRows}
            {accessRow}
        </CollectionList>
    );
});

const RemoteHostDraftRow = React.memo(function RemoteHostDraftRow() {
    const remoteHostDraftTitle = useCollectionDraftTitle();
    const { theme } = useUnistyles();
    return (
        <CollectionDraftRow
            rowRole="item"
            testID="settings.remoteHosts.rail.draft"
            titles={remoteHostDraftTitle}
            placeholder={t('settingsRemoteHostsPage.newHostTitle')}
            mark={(
                <HappierCollectionListMark>
                    <Icon name="desktop" size={20} color={theme.colors.text.secondary} />
                </HappierCollectionListMark>
            )}
        />
    );
});

/** The rail beside the open page. */
export const RemoteHostsRail = React.memo(function RemoteHostsRail() {
    return <RemoteHostsCollectionList variant="rail" />;
});

/**
 * `/settings/remote-hosts`. Beside the rail something is always selected, so the index lands on a
 * host (or the new-host draft); where no rail shows, it is the list page and rows push their page.
 */
export const RemoteHostsSettingsIndex = React.memo(function RemoteHostsSettingsIndex() {
    const view = useHappierCollectionIndexView();
    if (view === 'pending') return null;
    if (view === 'land') return <RemoteHostsLanding />;
    return <RemoteHostsIndexPage />;
});

const RemoteHostsIndexPage = React.memo(function RemoteHostsIndexPage() {
    const addButton = useAddRemoteHostButton(false);
    return (
        <ItemList>
            <SettingsPageHeader
                testID="settings.remoteHosts.header"
                description={t('settingsRemoteHostsPage.pageDescription')}
                actions={addButton}
            />
            <RemoteHostsCollectionList variant="page" />
        </ItemList>
    );
});

const ADD_HOST_SETTINGS = [REMOTE_HOSTS_SETTINGS.settings.addHost];

export function renderRemoteHostCatalogState(
    { scope, catalogStatus }: Pick<RemoteHostsCollectionController, 'scope' | 'catalogStatus'>,
    testID: string,
): React.ReactElement {
    const failed = catalogStatus === 'unavailable' || catalogStatus === 'partial';
    return (
        <ItemList>
            <SurfaceStateCard testID={testID} kind={failed ? 'error' : 'loading'}
                title={t(failed ? 'errors.operationFailed' : 'common.loading')}
                action={failed && scope ? {
                    label: t('common.retry'),
                    onPress: () => { fireAndForget(refreshRemoteHostCatalog(scope), { tag: 'RemoteHosts.catalog.retry' }); },
                } : undefined} />
        </ItemList>
    );
}

const RemoteHostsLanding = React.memo(function RemoteHostsLanding() {
    const collection = useRemoteHostsCollection();
    const addHostRequested = useSettingRevealRequested(ADD_HOST_SETTINGS);
    if (!collection.catalogComplete) return renderRemoteHostCatalogState(collection, 'settings.remoteHosts.landing.catalog');
    const href = resolveRemoteHostsLandingHref(collection.hosts.map((host) => host.id), readLastVisitedRemoteHostId(), { addHostRequested });
    return <Redirect href={href as never} />;
});

/**
 * Keys and connections: host keys this device trusts, tunnels open to saved hosts, access routes
 * and SSH setups that were interrupted. They concern every host, so they have their own page.
 */
export const RemoteHostsAccessPage = React.memo(function RemoteHostsAccessPage() {
    const {
        activeRemoteHostSshTunnels,
        hostNameById,
        sshTunnelControl,
        accessChannels,
        accessEndpointProjection,
        handleAccessEndpointRemediationActionPress,
    } = useRemoteHostsCollection();
    return (
        <ItemList>
            <SettingsPageHeader
                testID="settings.remoteHosts.access.header"
                alwaysShowTitle
                title={t('settingsRemoteHostsPage.accessTitle')}
                description={t('settingsRemoteHostsPage.accessPageDescription')}
            />
            <TrustedHostKeysSection />
            {activeRemoteHostSshTunnels.length > 0 ? (
                <ItemGroup
                    title={t('settings.remoteHostsSshTunnelGroupTitle')}
                    description={t('settingsRemoteHostsPage.sshTunnelsDescription')}
                >
                    {activeRemoteHostSshTunnels.map((tunnel) => {
                        const remoteHostId = tunnel.remoteHostId ?? tunnel.tunnelKey;
                        const label = (tunnel.remoteHostId ? hostNameById.get(tunnel.remoteHostId) : null) ?? tunnel.tunnelKey;
                        return (
                            <RemoteHostTunnelRows
                                key={tunnel.tunnelKey}
                                testIdSuffix={remoteHostId}
                                label={label}
                                url={tunnel.httpBaseUrl}
                                onStop={() => { void sshTunnelControl.stopTunnel(tunnel.tunnelKey); }}
                            />
                        );
                    })}
                </ItemGroup>
            ) : null}
            {accessChannels.length > 0 ? (
                <AccessEndpointSettingsSection
                    channels={accessChannels}
                    remediationActions={accessEndpointProjection.remediationActions}
                    onRemediationActionPress={handleAccessEndpointRemediationActionPress}
                />
            ) : null}
            <RemoteHostInterruptedSetups />
        </ItemList>
    );
});

/** An open tunnel to a host, and the one action it has: stop. */
export const RemoteHostTunnelRows = React.memo(function RemoteHostTunnelRows(props: Readonly<{
    testIdSuffix: string;
    label: string;
    url: string;
    onStop: () => void;
}>) {
    return (
        <>
            <Item
                testID={`settings.remoteHosts.sshTunnel.${props.testIdSuffix}`}
                title={t('settings.remoteHostsSshTunnelActiveTitle', { host: props.label })}
                subtitle={t('settings.remoteHostsSshTunnelActiveSubtitle', { url: props.url })}
                mode="info"
                showChevron={false}
            />
            <Item
                testID={`settings.remoteHosts.sshTunnel.stop.${props.testIdSuffix}`}
                title={t('settings.remoteHostsSshTunnelStopTitle')}
                showChevron={false}
                onPress={props.onStop}
            />
        </>
    );
});

/** SSH setups the app was running when it last closed, for every host or one (`hostId`). */
export const RemoteHostInterruptedSetups = React.memo(function RemoteHostInterruptedSetups(props: Readonly<{ hostId?: string }>) {
    const { nativeSshBootstrapInterruptions } = useRemoteHostsCollection();
    const interruptions = props.hostId
        ? nativeSshBootstrapInterruptions.interruptions.filter((interruption) => interruption.remoteHostId === props.hostId)
        : nativeSshBootstrapInterruptions.interruptions;
    if (interruptions.length === 0) return null;
    return (
        <ItemGroup title={t('settings.remoteHostsActiveTaskTitle')}>
            {interruptions.map((interruption) => (
                <Item
                    key={interruption.marker.key}
                    testID={`settings.remoteHosts.interruptedBootstrap.${interruption.remoteHostId}`}
                    title={t('settings.remoteHostsSetupAsMachineTitle')}
                    subtitle={interruption.remoteHostName}
                    mode="info"
                    showChevron={false}
                    rightElement={(
                        <ItemRowActions
                            title={interruption.remoteHostName}
                            actions={[{
                                id: 'clearInterruptedBootstrap',
                                title: t('common.remove'),
                                icon: 'x-circle',
                                onPress: () => {
                                    nativeSshBootstrapInterruptions.clearInterruption(interruption.marker.key);
                                },
                            }]}
                            compactThreshold={Number.MAX_SAFE_INTEGER}
                        />
                    )}
                />
            ))}
        </ItemGroup>
    );
});
