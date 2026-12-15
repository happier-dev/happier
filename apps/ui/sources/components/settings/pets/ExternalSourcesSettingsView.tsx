import * as React from 'react';
import { View } from 'react-native';

import {
    EXTERNAL_SOURCES_RPC_METHODS,
    ExternalSourcesBackupsResponseV1Schema,
    ExternalSourcesConfigMutationResponseV1Schema,
    ExternalSourcesDiagnosticsResponseV1Schema,
    ExternalSourcesSnapshotResponseV1Schema,
    ExternalSourceSessionActionResponseV1Schema,
    type ExternalSourceSessionV1,
} from '@happier-dev/protocol';

import { Icon } from '@/components/ui/icons/Icon';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { Text } from '@/components/ui/text/Text';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useAllMachines } from '@/sync/domains/state/storage';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { t } from '@/text';
import { toTestIdSafeValue } from '@/utils/ui/toTestIdSafeValue';

type Snapshot = Extract<ReturnType<typeof ExternalSourcesSnapshotResponseV1Schema.parse>, { ok: true }>;
type Backups = Extract<ReturnType<typeof ExternalSourcesBackupsResponseV1Schema.parse>, { ok: true }>;
type DiagnosticsReport = Extract<ReturnType<typeof ExternalSourcesDiagnosticsResponseV1Schema.parse>, { ok: true }>['report'];

function resolveSessionTestId(session: ExternalSourceSessionV1): string {
    return toTestIdSafeValue(`${session.sourceId}-${session.sessionId}`);
}

export function ExternalSourcesSettingsView(): React.ReactElement {
    const machines = useAllMachines();
    const activeServer = useActiveServerSnapshot();
    const machineId = machines.find((machine) => machine.active)?.id ?? machines[0]?.id ?? '';
    const serverId = String(activeServer.serverId ?? '').trim();
    const [snapshot, setSnapshot] = React.useState<Snapshot | null>(null);
    const [backups, setBackups] = React.useState<Backups | null>(null);
    const [diagnostics, setDiagnostics] = React.useState<DiagnosticsReport | null>(null);
    const [state, setState] = React.useState<'loading' | 'ready' | 'unavailable'>('loading');
    const [busy, setBusy] = React.useState(false);
    const mountedRef = React.useRef(true);

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const call = React.useCallback(async <T,>(method: string, payload: unknown): Promise<T | null> => {
        if (!machineId || !serverId) return null;
        try {
            return await machineRpcWithServerScope<unknown, unknown>({
                machineId,
                serverId,
                method,
                payload,
            }) as T;
        } catch {
            return null;
        }
    }, [machineId, serverId]);

    const load = React.useCallback(async () => {
        if (!machineId || !serverId) {
            if (mountedRef.current) setState('unavailable');
            return;
        }
        if (mountedRef.current) setBusy(true);
        const [snapshotRaw, backupsRaw] = await Promise.all([
            call<unknown>(EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT, {}),
            call<unknown>(EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS, {}),
        ]);
        const parsedSnapshot = ExternalSourcesSnapshotResponseV1Schema.safeParse(snapshotRaw);
        const parsedBackups = ExternalSourcesBackupsResponseV1Schema.safeParse(backupsRaw);
        if (!mountedRef.current) return;
        if (parsedSnapshot.success && parsedSnapshot.data.ok) {
            setSnapshot(parsedSnapshot.data);
            setState('ready');
        } else {
            setState('unavailable');
        }
        if (parsedBackups.success && parsedBackups.data.ok) {
            setBackups(parsedBackups.data);
        }
        setBusy(false);
    }, [call, machineId, serverId]);

    React.useEffect(() => {
        void load();
    }, [load]);

    const sessionAction = React.useCallback(async (method: string, session: ExternalSourceSessionV1) => {
        setBusy(true);
        const raw = await call<unknown>(method, {
            sourceId: session.sourceId,
            sessionId: session.sessionId,
            runId: session.runId,
        });
        const parsed = ExternalSourceSessionActionResponseV1Schema.safeParse(raw);
        if (parsed.success && parsed.data.ok) await load();
        else setBusy(false);
    }, [call, load]);

    const toggleNotifications = React.useCallback(async (enabled: boolean) => {
        if (!snapshot) return;
        setBusy(true);
        const raw = await call<unknown>(EXTERNAL_SOURCES_RPC_METHODS.SAVE_NOTIFICATIONS, {
            notifications: { ...snapshot.notifications, enabled },
        });
        const parsed = ExternalSourcesConfigMutationResponseV1Schema.safeParse(raw);
        if (parsed.success && parsed.data.ok) await load();
        else setBusy(false);
    }, [call, load, snapshot]);

    const restoreBackup = React.useCallback(async (file: 'preferences' | 'sources', id: string) => {
        setBusy(true);
        const raw = await call<unknown>(EXTERNAL_SOURCES_RPC_METHODS.RESTORE_BACKUP, { file, id });
        const parsed = ExternalSourcesConfigMutationResponseV1Schema.safeParse(raw);
        if (parsed.success && parsed.data.ok) await load();
        else setBusy(false);
    }, [call, load]);

    const loadDiagnostics = React.useCallback(async () => {
        setBusy(true);
        const raw = await call<unknown>(EXTERNAL_SOURCES_RPC_METHODS.GET_DIAGNOSTICS, {});
        const parsed = ExternalSourcesDiagnosticsResponseV1Schema.safeParse(raw);
        if (mountedRef.current) {
            setDiagnostics(parsed.success && parsed.data.ok ? parsed.data.report : null);
            setBusy(false);
        }
    }, [call]);

    if (state === 'unavailable') {
        return (
            <ItemList style={{ paddingTop: 0 }}>
                <ItemGroup>
                    <Item
                        testID="settings-external-sources-unavailable"
                        title={t('settingsExternalSources.title')}
                        subtitle={t('settingsExternalSources.unavailable')}
                        icon={<Icon name="warning" size={24} color="#D28B66" />}
                        mode="info"
                    />
                </ItemGroup>
            </ItemList>
        );
    }

    const activeSnapshot = snapshot;
    const sessionItems = activeSnapshot?.sessions ?? [];

    return (
        <ItemList style={{ paddingTop: 0 }} testID="settings-external-sources-screen">
            <ItemGroup>
                <Item
                    testID="settings-external-sources-refresh"
                    title={t('settingsExternalSources.refresh')}
                    subtitle={t('settingsExternalSources.title')}
                    icon={<Icon name="arrow-clockwise" size={24} color="#689DC2" />}
                    loading={busy && state === 'loading'}
                    onPress={() => void load()}
                />
            </ItemGroup>

            <ItemGroup title={t('settingsExternalSources.sourcesTitle')}>
                {(activeSnapshot?.sources ?? []).map((source) => (
                    <Item
                        key={source.id}
                        testID={`settings-external-sources-source-${toTestIdSafeValue(source.id)}`}
                        title={source.name}
                        subtitle={source.adapter}
                        icon={<Icon name="circle" size={20} color={source.color} />}
                        mode="info"
                    />
                ))}
            </ItemGroup>

            <ItemGroup title={t('settingsExternalSources.sessionsTitle')}>
                {sessionItems.length === 0 ? (
                    <Item
                        testID="settings-external-sources-sessions-empty"
                        title={t('settingsExternalSources.noSessions')}
                        icon={<Icon name="tray" size={24} color="#8C9AAE" />}
                        mode="info"
                    />
                ) : sessionItems.map((session) => {
                    const safe = resolveSessionTestId(session);
                    return (
                        <Item
                            key={session.id}
                            testID={`settings-external-sources-session-${safe}`}
                            title={session.title}
                            subtitle={`${session.sourceName} · ${session.presentation}`}
                            icon={<Icon name="folder" size={24} color={session.sourceColor} />}
                            rightElement={(
                                <ItemRowActions
                                    title={session.title}
                                    compactActionIds={['mark-read', 'stop-tracking']}
                                    actions={[
                                        ...(session.unread ? [{
                                            id: 'mark-read',
                                            title: t('settingsExternalSources.markRead'),
                                            icon: 'check' as const,
                                            inlineTestID: `settings-external-sources-mark-read-${safe}`,
                                            onPress: () => void sessionAction(EXTERNAL_SOURCES_RPC_METHODS.MARK_READ, session),
                                        }] : []),
                                        {
                                            id: 'stop-tracking',
                                            title: t('settingsExternalSources.stopTracking'),
                                            icon: 'x' as const,
                                            inlineTestID: `settings-external-sources-stop-tracking-${safe}`,
                                            onPress: () => void sessionAction(EXTERNAL_SOURCES_RPC_METHODS.MANUAL_END, session),
                                        },
                                    ]}
                                />
                            )}
                            mode="info"
                        />
                    );
                })}
            </ItemGroup>

            <ItemGroup title={t('settingsExternalSources.notificationsTitle')}>
                <Item
                    testID="settings-external-sources-notifications-enabled"
                    title={t('settings.notifications')}
                    subtitle={activeSnapshot?.notifications.enabled
                        ? t('settingsExternalSources.notificationsEnabledSubtitle')
                        : t('settingsExternalSources.notificationsDisabledSubtitle')}
                    icon={<Icon name="bell" size={24} color="#D28B66" />}
                    rightElement={(
                        <Switch
                            testID="settings-external-sources-notifications-switch"
                            value={activeSnapshot?.notifications.enabled === true}
                            disabled={!activeSnapshot || busy}
                            onValueChange={(value) => void toggleNotifications(value)}
                        />
                    )}
                    showChevron={false}
                />
            </ItemGroup>

            <ItemGroup title={t('settingsExternalSources.diagnosticsTitle')}>
                <Item
                    testID="settings-external-sources-diagnostics-load"
                    title={t('settingsExternalSources.diagnosticsPreviewTitle')}
                    subtitle={t('settingsExternalSources.diagnosticsSubtitle')}
                    icon={<Icon name="shield" size={24} color="#68A879" />}
                    onPress={() => void loadDiagnostics()}
                />
                {diagnostics ? (
                    <View testID="settings-external-sources-diagnostics-preview">
                        <Text selectable style={{ fontSize: 12, padding: 12 }}>
                            {JSON.stringify(diagnostics, null, 2)}
                        </Text>
                    </View>
                ) : null}
            </ItemGroup>

            <View testID="settings-external-sources-backups">
                <ItemGroup title={t('settingsExternalSources.backupsTitle')}>
                    {(backups?.preferences?.length ?? 0) === 0 && (backups?.sources?.length ?? 0) === 0 ? (
                        <Item
                            testID="settings-external-sources-backups-empty"
                            title={t('settingsExternalSources.backupsEmpty')}
                            icon={<Icon name="archive" size={24} color="#8C9AAE" />}
                            mode="info"
                        />
                    ) : null}
                    {(['preferences', 'sources'] as const).flatMap((file) => (
                        (backups?.[file] ?? []).map((backup, index) => (
                            <Item
                                key={`${file}-${backup.id}`}
                                testID={`settings-external-sources-restore-${file}-${index}`}
                                title={`${file} · ${backup.createdAt}`}
                                subtitle={t('settingsExternalSources.restore')}
                                icon={<Icon name="archive" size={24} color="#9A84BC" />}
                                onPress={() => void restoreBackup(file, backup.id)}
                            />
                        ))
                    ))}
                </ItemGroup>
            </View>
        </ItemList>
    );
}
