import * as React from 'react';

import { useTabState } from '@/hooks/ui/useTabState';
import { PresentedDetailNavigationProvider } from '@/components/appShell/rightSidebar/usePresentedDetailNavigation';

type MainAppTabStateValue = ReturnType<typeof useTabState>;

const MainAppTabStateContext = React.createContext<MainAppTabStateValue | null>(null);

export const MainAppTabStateProvider = React.memo((props: Readonly<{ children: React.ReactNode }>) => {
    const value = useTabState();
    return (
        <MainAppTabStateContext.Provider value={value}>
            <PresentedDetailNavigationProvider>{props.children}</PresentedDetailNavigationProvider>
        </MainAppTabStateContext.Provider>
    );
});

export function useMainAppTabState(): MainAppTabStateValue {
    const value = React.useContext(MainAppTabStateContext);
    if (!value) {
        throw new Error('useMainAppTabState must be used within MainAppTabStateProvider');
    }
    return value;
}
