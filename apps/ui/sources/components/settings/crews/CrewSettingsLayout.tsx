import * as React from 'react';
import { useLocalSearchParams, usePathname, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SettingsCollectionLayout } from '@/components/settings/shell/SettingsCollectionLayout';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';

import { CrewCollectionRail } from './CrewSettingsHome';
import { CREWS_COLLECTION_ROOT, crewRoute, crewSettingsHref, newCrewRoute, resolveCrewSelection, resolveCrewsChildRoute } from './crewCollectionRoutes';
import { CrewCollectionContext, useCrewCatalog, useScopedCrewActions } from './useCrewCollection';

export function CrewSettingsLayout() {
    const params = useLocalSearchParams<{ serverId?: string | string[] }>();
    const serverId = Array.isArray(params.serverId) ? params.serverId[0] : params.serverId;
    const actions = useScopedCrewActions(serverId);
    return <ScopedCrewSettingsLayout key={actions.scope ? serverAccountScopeKeySuffix(actions.scope) : 'unavailable'}
        actions={actions} serverId={serverId} />;
}

function ScopedCrewSettingsLayout({ actions, serverId }: Readonly<{
    actions: ReturnType<typeof useScopedCrewActions>; serverId?: string;
}>) {
    const pathname = usePathname();
    const router = useRouter();
    const catalog = useCrewCatalog(actions, serverId);
    return <CrewCollectionContext.Provider value={catalog}>
        <SettingsCollectionLayout navigator="crews" rootPathname={CREWS_COLLECTION_ROOT}
            resolveChildRoute={resolveCrewsChildRoute} railWidth="detailed" detailMinWidthPx={480}
            rail={<CrewCollectionRail selectedId={resolveCrewSelection(pathname)}
                onNew={() => router.replace(crewSettingsHref(newCrewRoute(), serverId))}
                onOpen={crewId => router.replace(crewSettingsHref(crewRoute(crewId), serverId))} />}
            testID="settings-crews" />
    </CrewCollectionContext.Provider>;
}
