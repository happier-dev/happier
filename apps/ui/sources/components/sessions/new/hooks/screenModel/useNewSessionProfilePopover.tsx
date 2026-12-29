import * as React from 'react';

import { buildNewSessionProfileSelectionPopover } from '@/components/sessions/new/components/buildNewSessionProfileSelectionPopover';

type BuildProfileSelectionPopoverParams = Parameters<typeof buildNewSessionProfileSelectionPopover>[0];
type ProfilePopover = ReturnType<typeof buildNewSessionProfileSelectionPopover>['profilePopover'];

export function useNewSessionProfilePopover(params: Readonly<{
    profilesProps: BuildProfileSelectionPopoverParams['profilesProps'];
    serverId: BuildProfileSelectionPopoverParams['serverId'];
    machineName: BuildProfileSelectionPopoverParams['machineName'];
    popoverBoundaryRef: BuildProfileSelectionPopoverParams['popoverBoundaryRef'];
}>): Readonly<{
    profilePopover: ProfilePopover;
}> {
    const { profilePopover } = React.useMemo(() => {
        return buildNewSessionProfileSelectionPopover({
            profilesProps: params.profilesProps,
            serverId: params.serverId,
            machineName: params.machineName,
            popoverBoundaryRef: params.popoverBoundaryRef,
        });
    }, [
        params.machineName,
        params.popoverBoundaryRef,
        params.profilesProps,
        params.serverId,
    ]);

    return { profilePopover };
}
