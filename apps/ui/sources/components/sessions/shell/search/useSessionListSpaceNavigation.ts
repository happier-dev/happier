import * as React from 'react';

import { neighbourHappierCollectionSpaceId } from '@happier-dev/plugin-ui/presentation';
import { selectCollectionSpace } from '@/sync/domains/session/listing/sessionListSpaces';
import type { SessionListViewFilterController } from './useSessionListViewFilterController';

/** Strip, menu, digit and title-swipe intents navigate through the device UI-state owner. */
export function useSessionListSpaceNavigation(controller: SessionListViewFilterController) {
    const selectSpace = React.useCallback((spaceId: string): boolean => {
        if (!controller.spacesEnabled || !controller.spacesReady || !controller.spaceSettingsScope
            || !controller.spaces.some(space => space.id === spaceId)) return false;
        selectCollectionSpace(controller.spaceSettingsScope, 'sessionWork', spaceId);
        if (spaceId === controller.selectedSpaceId) controller.resetFilters();
        return true;
    }, [controller.resetFilters, controller.selectedSpaceId, controller.spaces, controller.spaceSettingsScope, controller.spacesEnabled, controller.spacesReady]);
    const selectOrdinal = React.useCallback((ordinal: number): boolean => {
        if (!controller.spacesEnabled || !Number.isInteger(ordinal) || ordinal < 1) return false;
        const space = controller.spaces[ordinal - 1];
        if (!space) return false;
        return selectSpace(space.id);
    }, [controller.spaces, controller.spacesEnabled, selectSpace]);
    const selectRelative = React.useCallback((direction: -1 | 1): boolean => {
        const spaceId = controller.spacesEnabled ? neighbourHappierCollectionSpaceId(controller.spaces, controller.selectedSpaceId, direction) : null;
        if (spaceId === null) return false;
        return selectSpace(spaceId);
    }, [controller.selectedSpaceId, controller.spaces, controller.spacesEnabled, selectSpace]);
    const [filterOpenRequested, setFilterOpenRequested] = React.useState(false);
    const acknowledgeFilterOpenRequest = React.useCallback(() => setFilterOpenRequested(false), []);
    const { navigationRequest, spacesReady, spacesEnabled, selectedSpaceId, retentionScopeKey,
        contextDefaultFilters, updateFilters, acknowledgeNavigationRequest } = controller;
    React.useEffect(() => {
        if (!navigationRequest || !spacesReady) return;
        if (!spacesEnabled || selectedSpaceId === 'my-work') {
            updateFilters(navigationRequest.kind === 'coordinators'
                ? { ...contextDefaultFilters, coordinator: 'coordinator' }
                : { ...contextDefaultFilters, homeServerIds: [navigationRequest.accountScope.serverId],
                    machines: { include: [{ serverId: navigationRequest.accountScope.serverId, machineId: navigationRequest.machineId }], exclude: [] } });
            // Consume the retained intent only after its destination carries the filter.
            acknowledgeNavigationRequest();
            if (navigationRequest.kind === 'coordinators') setFilterOpenRequested(true);
            return;
        }
        // The selected Space's next projection carries the retained intent.
        void selectSpace('my-work');
    }, [acknowledgeNavigationRequest, contextDefaultFilters, retentionScopeKey,
        selectSpace, selectedSpaceId, navigationRequest, spacesReady, spacesEnabled, updateFilters]);
    return React.useMemo(() => ({ selectSpace, selectOrdinal, selectRelative, filterOpenRequested, acknowledgeFilterOpenRequest }),
        [acknowledgeFilterOpenRequest, filterOpenRequested, selectOrdinal, selectRelative, selectSpace]);
}
