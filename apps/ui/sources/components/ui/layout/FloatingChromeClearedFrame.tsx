import * as React from 'react';
import { View } from 'react-native';

import { FloatingChromeClearanceReservedContext, useFloatingChromeClearanceReservation } from './useFloatingChromeClearance';

/**
 * A page body that stops above the shell's floating bottom chrome (a phone's tab bar, a docked New Session) when
 * the content inside owns its own scrolling. It reserves that chrome for its whole subtree, so a pinned footer or
 * page bar inside it (a pushed detail's actions) clears it once, not twice.
 */
export function FloatingChromeClearedFrame({ enabled = true, style, children, ...rest }: React.ComponentPropsWithRef<typeof View> & Readonly<{
    /** A responsive host can already own bottom room at some widths (for example a phone composer). */
    enabled?: boolean;
}>) {
    const { clearance, reserved } = useFloatingChromeClearanceReservation();
    const inheritedReservation = React.useContext(FloatingChromeClearanceReservedContext);
    return (
        <View {...rest} style={enabled && clearance > 0 ? [style, { paddingBottom: clearance }] : style}>
            <FloatingChromeClearanceReservedContext.Provider value={enabled ? reserved : inheritedReservation}>
                {children}
            </FloatingChromeClearanceReservedContext.Provider>
        </View>
    );
}
