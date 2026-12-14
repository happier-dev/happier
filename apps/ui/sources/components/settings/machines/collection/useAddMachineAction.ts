import { useMemo } from 'react';
import type { ImperativeRouter } from 'expo-router';

import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';

import { MACHINES_ADD_ROUTE } from './machineCollectionModel';

export function useAddMachineAction(router: Pick<ImperativeRouter, 'push'>) {
    const label = t('settings.addMachine');
    return useMemo(() => ({
        label,
        onPress: () => { runGuardedNavigation(() => router.push(MACHINES_ADD_ROUTE)); },
    }), [label, router]);
}
