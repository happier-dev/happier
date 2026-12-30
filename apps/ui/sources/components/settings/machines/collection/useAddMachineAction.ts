import { useMemo } from 'react';
import type { ImperativeRouter } from 'expo-router';

import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';

import { buildMachineAddHref } from './machineCollectionModel';

export function useAddMachineAction(router: Pick<ImperativeRouter, 'push'>, serverId?: string) {
    const label = t('settings.addMachine');
    return useMemo(() => ({
        label,
        onPress: () => { runGuardedNavigation(() => router.push(buildMachineAddHref({ serverId }))); },
    }), [label, router, serverId]);
}
