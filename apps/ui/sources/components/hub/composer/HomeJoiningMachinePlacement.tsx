import * as React from 'react';

import { settleHomeMachineArrival, type HomeMachineArrival } from '@/components/hub/homeArrival';
import { useAwaitedMachineArrival } from '@/components/onboarding/detection/useAwaitedMachineArrival';

export const HomeJoiningMachine = React.createContext<HomeMachineArrival | null>(null);

export function HomeJoiningMachinePlacement({ pending, showControls, children }: React.PropsWithChildren<Readonly<{
    pending: HomeMachineArrival | null;
    showControls: () => void;
}>>) {
    React.useLayoutEffect(() => {
        if (pending) showControls();
    }, [pending, showControls]);
    return <HomeJoiningMachine.Provider value={pending}>{children}</HomeJoiningMachine.Provider>;
}

export function HomeJoiningMachineWatch({ pending }: Readonly<{ pending: HomeMachineArrival }>) {
    const arrival = useAwaitedMachineArrival({ serverId: pending.scope.scope.serverId, machineId: pending.machineId });
    React.useLayoutEffect(() => {
        if (arrival.status === 'arrived') settleHomeMachineArrival(pending);
    }, [arrival.status, pending]);
    return null;
}
