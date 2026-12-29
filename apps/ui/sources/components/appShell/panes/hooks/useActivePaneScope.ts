import * as React from 'react';
import { useDestinationFocusSignal } from '@/components/appShell/workspace/destinationInstanceContext';
import { followSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useAppPaneContext } from '../AppPaneProvider';

export function useActivePaneScope(scopeId: string, enabled = true): void {
    const dispatch = useAppPaneContext(value => value.dispatch);
    const screenFocus = useDestinationFocusSignal();

    React.useEffect(() => {
        if (!enabled) return;
        return followSignal(screenFocus, focused => {
            if (!focused) return;
            dispatch({ type: 'activateScope', scopeId });
            return () => dispatch({ type: 'releaseScope', scopeId });
        });
    }, [dispatch, enabled, scopeId, screenFocus]);
}
