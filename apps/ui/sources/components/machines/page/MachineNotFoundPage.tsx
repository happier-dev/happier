import * as React from 'react';
import { useHappierCollectionLayout } from '@happier-dev/plugin-ui/presentation';

import { Stack, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { RouteFallbackBackButton } from '@/components/navigation/root/sessionsFallbackBack';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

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
    // Beside a Machines list the collection's chrome leads back; a phone shows only this page.
    const phone = useDeviceType() === 'phone';
    const hostedBesideList = useHappierCollectionLayout() !== null && !phone;
    const screenOptions = React.useMemo<React.ComponentProps<typeof Stack.Screen>['options']>(() => ({ headerShown: !hostedBesideList, headerTitle: '',
        headerBackTitle: t('machine.back'),
        // Opened from a link there is no page behind this one, and the header draws no arrow of its own.
        headerLeft: ({ tintColor }) => <RouteFallbackBackButton testID="machine-page-back"
            fallbackHref={machinesIndexHref(door) as never} tintColor={tintColor} />,
    }), [door, hostedBesideList]);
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
