import * as React from 'react';
import type { PlaceableAppShellColumnId } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { ColumnDestinationRows } from '@/components/appShell/destinations/ColumnDestinationRows';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { HomeBotFaces } from '@/components/hub/HomeBotFaces';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

export type SessionsListStorageChromeProps = Readonly<{
    /** The column these rows stand in. */
    column: PlaceableAppShellColumnId;
}>;

export const SessionsListStorageChrome = React.memo((props: SessionsListStorageChromeProps) => {
    const scope = captureActiveServerAccountScopeLifetime()?.scope ?? null;
    const universalSearchScope = scope ? {
        accountId: scope.accountId,
        serverId: scope.serverId,
        sessionId: null,
        machineId: null,
        rootPath: null,
    } : undefined;
    const presented = useLayoutPresentationActive();
    return (
        <>
            <ColumnDestinationRows
                column={props.column}
                universalSearchScope={universalSearchScope}
            />
            {/* The Bots rail heads the session list (lab session-orchestration L1); its faces hold still while hidden. */}
            {props.column === 'sessions' ? <HomeBotFaces presentation="column" visible={presented} /> : null}
        </>
    );
});
