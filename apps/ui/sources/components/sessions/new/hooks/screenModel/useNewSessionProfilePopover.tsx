import * as React from 'react';

import { buildNewSessionProfileSelectionPopover } from '@/components/sessions/new/components/buildNewSessionProfileSelectionPopover';

type BuildProfileSelectionPopoverParams = Parameters<typeof buildNewSessionProfileSelectionPopover>[0];
type ProfilePopover = ReturnType<typeof buildNewSessionProfileSelectionPopover>['profilePopover'];

export function useNewSessionProfilePopover(params: Readonly<{
    profilesProps: BuildProfileSelectionPopoverParams['profilesProps'];
    serverId: BuildProfileSelectionPopoverParams['serverId'];
    machineName: BuildProfileSelectionPopoverParams['machineName'];
    folderLabel?: BuildProfileSelectionPopoverParams['folderLabel'];
    popoverBoundaryRef: BuildProfileSelectionPopoverParams['popoverBoundaryRef'];
}>): Readonly<{
    profilePopover: ProfilePopover;
}> {
    const { profilePopover } = React.useMemo(() => {
        return buildNewSessionProfileSelectionPopover({
            profilesProps: params.profilesProps,
            serverId: params.serverId,
            machineName: params.machineName,
            folderLabel: params.folderLabel,
            popoverBoundaryRef: params.popoverBoundaryRef,
        });
    }, [
        params.folderLabel,
        params.machineName,
        params.popoverBoundaryRef,
        params.profilesProps,
        params.serverId,
    ]);

    return { profilePopover };
}
