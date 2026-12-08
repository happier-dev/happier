import * as React from 'react';

import type { SessionMobileSurface } from './sessionCockpitState';

type SessionCockpitSurfaceNavigation = Readonly<{
    switchSurface: (surface: SessionMobileSurface) => void;
    /** True when Back was handled inside the Session; false leaves its outer route to handle Back. */
    returnToPreviousSurface: () => boolean | void;
}>;

const SessionCockpitSurfaceNavigationContext = React.createContext<SessionCockpitSurfaceNavigation | null>(null);

export const SessionCockpitSurfaceNavigationProvider = SessionCockpitSurfaceNavigationContext.Provider;

export function useSessionCockpitSurfaceNavigation(): SessionCockpitSurfaceNavigation | null {
    return React.useContext(SessionCockpitSurfaceNavigationContext);
}
