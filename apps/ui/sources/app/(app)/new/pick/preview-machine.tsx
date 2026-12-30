import { useMachineFavorites } from '@/sync/store/settingsWriters';
import React from 'react';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { CommonActions } from 'expo-router/build/react-navigation/native/index';

import { MachineSelector } from '@/components/sessions/new/components/MachineSelector';
import { useServerScopedMachineOptions } from '@/components/sessions/new/hooks/machines/useServerScopedMachineOptions';
import { useActiveMachineFacts } from '@/sync/domains/state/storage';
import { getActiveServerId } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import { NewSessionPickerRouteScreen } from '@/components/sessions/new/navigation/NewSessionPickerRouteScreen';
import { useMachinePickerRouteOptions } from '@/components/sessions/new/navigation/machinePickerRouteOptions';
import { sync } from '@/sync/sync';
import { fireAndForget } from '@/utils/system/fireAndForget';

export default React.memo(function PreviewMachinePickerScreen() {
    const router = useRouter();
    const navigation = useNavigation();
    const { editorRouteKey, selectedId } = useLocalSearchParams<{ editorRouteKey?: string; selectedId?: string }>();
    const activeMachines = useActiveMachineFacts();
    const activeServerId = getActiveServerId();
    const allowedServerIds = React.useMemo(() => [activeServerId], [activeServerId]);
    const groups = useServerScopedMachineOptions({
        allowedServerIds,
        activeServerId,
        activeMachines,
        inventoryPurpose: 'launch',
    });
    const machines = React.useMemo(() => groups.flatMap(group => group.machines), [groups]);
    const [favoriteMachines, toggleFavorite] = useMachineFavorites();
    const selectedMachine = machines.find((machine) => machine.id === selectedId) ?? null;

    // The Machine picker route chrome (title with Refresh, plus Cancel), as on the Machine route.
    const [isRefreshing, setIsRefreshing] = React.useState(false);
    const handleRefresh = React.useCallback(() => {
        if (isRefreshing) return;
        setIsRefreshing(true);
        fireAndForget(
            sync.refreshMachinesThrottled({ staleMs: 0, force: true }).finally(() => setIsRefreshing(false)),
            { tag: 'PreviewMachinePickerScreen.refreshMachines' },
        );
    }, [isRefreshing]);
    const handleBack = React.useCallback(() => router.back(), [router]);
    const screenOptions = useMachinePickerRouteOptions({
        title: t('profiles.previewMachine.title'),
        cancelTestID: 'new-session-preview-machine-picker-cancel',
        onBack: handleBack,
        onRefresh: handleRefresh,
        isRefreshing,
    });

    const favoriteMachineList = React.useMemo(() => {
        const byId = new Map(machines.map((m) => [m.id, m] as const));
        return favoriteMachines.map((id: string) => byId.get(id)).filter(Boolean) as typeof machines;
    }, [favoriteMachines, machines]);

    return (
        <NewSessionPickerRouteScreen options={screenOptions}>
            <MachineSelector
                machines={machines}
                serverId={activeServerId}
                selectedMachine={selectedMachine}
                favoriteMachines={favoriteMachineList}
                showRecent={false}
                showFavorites={favoriteMachineList.length > 0}
                showSearch
                searchPlacement={favoriteMachineList.length > 0 ? 'favorites' : 'all'}
                onSelect={(machine) => {
                    if (editorRouteKey) {
                        navigation.dispatch({
                            ...CommonActions.setParams({ previewMachineId: machine.id }),
                            source: editorRouteKey,
                        });
                    }
                    handleBack();
                }}
                onToggleFavorite={(machine) => toggleFavorite(machine.id)}
            />
        </NewSessionPickerRouteScreen>
    );
});
