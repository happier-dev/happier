import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { HomeComputeSizeV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { isWorkspacePathWithinRootV1, resolveWorkspacePathBasenameV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { DEFAULT_WORKSPACE_ARCHIVE_EXCLUDED_TOP_LEVEL_DIRS } from '@happier-dev/transfers';

import { resolveWorkspaceRefDisplayNames } from '@/components/projects/resolveWorkspaceRefDisplayName';
import { cloudComputerSizeText } from '@/components/settings/machines/managed/managedSizePresentation';
import { useWaitingMachine } from '@/components/settings/machines/managed/useWaitingMachine';
import { describeDownloadFailure } from '@/components/transfers/describeUploadFailure';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { MeterBar } from '@/components/ui/lists/MeterBar';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { Text } from '@/components/ui/text/Text';
import { WorkspaceDownloadTrigger } from '@/components/workspaces/files/file/WorkspaceFileDownloadButton';
import { useWorkspaceFileTransfers, type WorkspaceDownloadState, type WorkspaceFileDownloadAction } from '@/hooks/workspaces/transfers/useWorkspaceFileTransfers';
import { readSessionListRowsForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { useSessionListRowsByServerId, useWorkspaceRefs } from '@/sync/store/hooks';
import { t } from '@/text';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';
import { listSessionFolders } from '@/utils/sessions/recentPaths';

export type CloudComputerFacts = Readonly<{ name: string; size?: HomeComputeSizeV1; machineId?: string }>;
type Workspace = Readonly<{ name: string; path: string }>;
/** What a download means for the answer: nothing yet, the person waits for it, it is there, or it failed. */
type DownloadStanding = 'none' | 'running' | 'there' | 'failed';
type ReportStanding = (key: string, standing: DownloadStanding) => void;

const KEPT_ACTIONS = ['save', 'share'] as const;

/**
 * What goes with the computers this question deletes, and the way to keep it: each computer by name, and the ZIP download
 * of each workspace on it. A download that runs or failed holds the question's yes through `onHold`, so nothing is deleted
 * on the promise of a file that isn't there. Closing the question ends its downloads.
 */
export function CloudComputerFilesBeforeDelete(props: Readonly<{ serverId: string | null; computers: readonly CloudComputerFacts[]; onHold: (reason: string | null) => void }>) {
    const { serverId, computers, onHold } = props;
    const [standings, setStandings] = React.useState<Readonly<Record<string, DownloadStanding>>>({});
    const report = React.useCallback<ReportStanding>((key, standing) =>
        setStandings(now => (now[key] ?? 'none') === standing ? now : { ...now, [key]: standing }), []);
    const hold = describeDownloadHold(Object.values(standings));
    React.useEffect(() => { onHold(hold); }, [hold, onHold]);
    const workspacesOf = useWorkspacesOnMachines(serverId);
    const listed = computers.map(computer => ({ computer, workspaces: computer.machineId ? workspacesOf(computer.machineId) : [] }));
    return <>
        {listed.map(({ computer, workspaces }, index) => (
            <CloudComputerFiles key={computer.machineId ?? `${index}`} serverId={serverId} computer={computer} workspaces={workspaces} standings={standings} report={report} />
        ))}
        {listed.some(({ workspaces }) => workspaces.length > 0) ? <CloudComputerFilesHint /> : null}
    </>;
}

export function describeDownloadHold(standings: readonly DownloadStanding[]): string | null {
    if (standings.includes('running')) return t('settingsAccount.encryptionCloudDownloadRunning');
    return standings.includes('failed') ? t('settingsAccount.encryptionCloudDownloadHolds') : null;
}

/** The checkouts the person works in on a machine, and the folders their Sessions there ran in that none of them covers. */
function useWorkspacesOnMachines(serverId: string | null): (machineId: string) => readonly Workspace[] {
    const refs = useWorkspaceRefs();
    const rows = useSessionListRowsByServerId(React.useMemo(() => serverId ? [serverId] : [], [serverId]));
    return React.useMemo(() => {
        const folders = serverId ? listSessionFolders(Object.values(readSessionListRowsForServerId(rows, serverId) ?? {}), serverId) : [];
        return machineId => {
            const own = refs.filter(ref => ref.machineId === machineId);
            const names = resolveWorkspaceRefDisplayNames(own);
            return [...own.map((ref, index) => ({ name: names[index]!, path: ref.rootPath })),
                ...folders.filter(folder => folder.machineId === machineId && !own.some(ref => isWorkspacePathWithinRootV1(folder.path, ref.rootPath)))
                    .map(({ path }) => ({ name: resolveWorkspacePathBasenameV1(path) ?? path, path }))];
        };
    }, [refs, rows, serverId]);
}

function CloudComputerFiles(props: Readonly<{ serverId: string | null; computer: CloudComputerFacts; workspaces: readonly Workspace[];
    standings: Readonly<Record<string, DownloadStanding>>; report: ReportStanding }>) {
    const { serverId, computer, workspaces, standings, report } = props;
    const waiting = useWaitingMachine(serverId, computer.machineId ?? null);
    const keyOf = (path: string) => `${computer.machineId}\u0000${path}`;
    // A connection that drops for a moment must not end a download, or take away the word that one is there.
    const off = waiting && !workspaces.some(({ path }) => (standings[keyOf(path)] ?? 'none') !== 'none') ? waiting : null;
    return (
        <CloudComputerFilesGroup computer={computer}>
            {workspaces.length === 0 || !serverId || !computer.machineId
                ? <Item mode="info" title={t('settingsAccount.encryptionCloudNoWorkspace')} quietTitle showChevron={false} />
                : off ? <CloudComputerOffRow title={off.tone === 'neutral' && off.action === undefined ? off.title : undefined} reason={off.reason}
                    {...(off.action && !off.opensPage ? { action: off.action } : {})} />
                    : workspaces.map(workspace => (
                        <WorkspaceDownload key={workspace.path} serverId={serverId} machineId={computer.machineId!} machineName={computer.name}
                            workspace={workspace} standingKey={keyOf(workspace.path)} report={report} />
                    ))}
        </CloudComputerFilesGroup>
    );
}

export function CloudComputerFilesGroup(props: React.PropsWithChildren<Readonly<{ computer: CloudComputerFacts }>>) {
    const { name, size } = props.computer;
    return <ItemGroup title={name} {...(size ? { description: cloudComputerSizeText(size), descriptionPlacement: 'inline' as const } : {})}>{props.children}</ItemGroup>;
}

/** The files of a computer that is off can't be read, and asking for them wakes nothing. Only its Start is offered here: another page would leave the question. */
export function CloudComputerOffRow(props: Readonly<{ title?: string; reason?: string; action?: Readonly<{ label: string; onPress: () => void }> }>) {
    return <Item mode="info" title={props.title ?? t('settingsAccount.encryptionCloudFilesOff')}
        subtitle={props.reason ?? t('settingsAccount.encryptionCloudFilesOffHint')} subtitleLines={0} accessibilityLiveRegion="polite" showChevron={false}
        rightElement={props.action ? <RoundButton testID="cloud-computer-files.start" size="small" display="secondary" title={props.action.label} onPress={props.action.onPress} /> : undefined} />;
}

/** What the ZIP really leaves out, so nobody takes it for everything that was there. */
export function CloudComputerFilesHint() {
    return <Text variant="meta" style={styles.hint}>
        {t('settingsAccount.encryptionCloudFilesHint', { folders: DEFAULT_WORKSPACE_ARCHIVE_EXCLUDED_TOP_LEVEL_DIRS.join(', ') })}
    </Text>;
}

function WorkspaceDownload(props: Readonly<{ serverId: string; machineId: string; machineName: string; workspace: Workspace; standingKey: string; report: ReportStanding }>) {
    const { serverId, machineId, standingKey, report } = props;
    const { path } = props.workspace;
    const { downloadState, startDownload, cancelDownload } = useWorkspaceFileTransfers({
        workspaceScope: React.useMemo(() => ({ serverId, machineId, rootPath: path }), [machineId, path, serverId]),
    });
    // The failure the person decided to do without; the next one asks again.
    const [skipped, setSkipped] = React.useState<WorkspaceDownloadState | null>(null);
    const state: WorkspaceDownloadState = downloadState === skipped ? { status: 'idle' } : downloadState;
    const standing = readDownloadStanding(state);
    React.useLayoutEffect(() => {
        report(standingKey, standing);
        return () => report(standingKey, 'none');
    }, [report, standing, standingKey]);
    return <WorkspaceDownloadRow workspace={props.workspace} machineName={props.machineName} state={state}
        onDownload={action => { void startDownload({ path, asZip: true, ...(action ? { action } : {}) }); }}
        onCancel={cancelDownload} onSkip={() => setSkipped(downloadState)} />;
}

export function readDownloadStanding(state: WorkspaceDownloadState): DownloadStanding {
    return state.status === 'downloading' ? 'running' : state.status === 'done' ? 'there' : state.status === 'error' ? 'failed' : 'none';
}

export function WorkspaceDownloadRow(props: Readonly<{ workspace: Workspace; machineName: string; state: WorkspaceDownloadState;
    onDownload: (action?: WorkspaceFileDownloadAction) => void; onCancel: () => void; onSkip: () => void }>) {
    const { theme } = useUnistyles();
    const { workspace: { name, path }, state } = props;
    const failed = state.status === 'error';
    const progress = state.status !== 'downloading' ? null : state.totalBytes === 0 ? t('settingsAccount.encryptionCloudDownloadPreparing')
        : t('files.transfers.downloading', { name: state.name, downloaded: formatAppDataBytes(state.downloadedBytes, { kind: 'storage' }),
            totalBytes: formatAppDataBytes(state.totalBytes, { kind: 'storage' }) });
    return (
        <Item
            testID={`cloud-computer-files:${path}`}
            mode="info"
            title={name}
            subtitle={progress ?? (state.status === 'done' ? t('settingsAccount.encryptionCloudDownloaded', { name: state.name })
                : failed ? describeDownloadFailure(state.reason, props.machineName) : path)}
            subtitleLines={failed ? 0 : 1}
            {...(failed || state.status === 'done' ? { subtitleLeading: <StatusDot size={6} color={theme.colors.state[failed ? 'warning' : 'success'].foreground} /> } : {})}
            accessibilityLiveRegion="polite"
            showChevron={false}
            rightElement={state.status === 'downloading'
                ? state.cancelable === false ? undefined
                    : <IconButton testID={`cloud-computer-files.cancel:${path}`} accessibilityLabel={t('common.cancel')} iconName="x" iconSize={16} size={28} onPress={props.onCancel} />
                : <View style={styles.actions}>
                    {failed ? <RoundButton testID={`cloud-computer-files.skip:${path}`} size="small" display="ghost" title={t('common.skip')} onPress={props.onSkip} /> : null}
                    <WorkspaceDownloadTrigger actions={KEPT_ACTIONS} onDownload={props.onDownload}>
                        {press => <RoundButton testID={`cloud-computer-files.${failed ? 'retry' : 'download'}:${path}`} size="small" display="secondary"
                            title={failed ? t('common.retry') : t('files.repositoryTree.actions.download')} onPress={press} />}
                    </WorkspaceDownloadTrigger>
                </View>}
            bottomElement={state.status === 'downloading' && state.totalBytes > 0
                ? <MeterBar tone="neutral" height={4} animated fillFraction={state.downloadedBytes / state.totalBytes} fillColor={theme.colors.text.link} progressAccessibilityLabel={progress!} />
                : undefined}
        />
    );
}

const styles = StyleSheet.create(theme => ({
    actions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    hint: { color: theme.colors.text.secondary, marginTop: theme.space.s12 },
}));
