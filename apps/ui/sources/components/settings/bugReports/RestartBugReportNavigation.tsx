import * as React from 'react';
import { Platform } from 'react-native';

import { useDestinationRouter } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useOptionalWorkspaceNavigation } from '@/components/appShell/workspace/WorkspaceNavigationContext';

/** Recovery enters through the same retained-destination owner as ordinary navigation. */
export function RestartBugReportNavigation(props: Readonly<{ pending: boolean; onDispatched: () => void }>) {
    const router = useDestinationRouter();
    const workspaceAdmitted = useOptionalWorkspaceNavigation(value => value?.active === true && !value.inputPending);
    // The native stack owns navigation independently of the workspace.
    const ready = Platform.OS !== 'web' || workspaceAdmitted;
    React.useEffect(() => {
        if (!props.pending || !ready) return;
        try {
            router.push('/settings/report-issue');
            props.onDispatched();
        } catch {
            console.warn('[bug-report] Could not open the saved crash report');
        }
    }, [props.onDispatched, props.pending, ready, router]);
    return null;
}
