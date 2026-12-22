import * as React from 'react';
import { useHappierCollectionLayout } from '@happier-dev/plugin-ui/presentation';

import { Stack, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import { machinesIndexHref } from './machinePageHref';
import { useMachinesDoor } from './machinesDoor';

/**
 * A machine page whose machine is gone: nothing of the machine's own header is true any more, so the whole page says
 * so, like every page that cannot open, and leads back to Machines. The navigation header keeps its way back, which
 * the machine's own header replaces on a phone.
 */
export function MachineNotFoundPage() {
    const door = useMachinesDoor();
    const router = useRouter();
    const hostedInCollection = useHappierCollectionLayout() !== null;
    const screenOptions = React.useMemo(() => ({ headerShown: !hostedInCollection, headerTitle: '',
        headerBackTitle: t('machine.back'), headerBackVisible: true } as const), [hostedInCollection]);
    return (
        <>
            <Stack.Screen options={screenOptions} />
            <SurfaceStateCard replacesContent testID="machine-detail-not-found" kind="unavailable"
                title={t('machine.notFound')} reason={t('machine.notFoundReason')}
                action={{ label: t('managedMachines.detail.backToMachines'), testID: 'machine-detail-not-found-back',
                    onPress: () => router.push(machinesIndexHref(door) as never) }} />
        </>
    );
}
