import { createContext, useContext } from 'react';

export const PhoneComposerDockContext = createContext(false);

export function usePhoneComposerDock(): boolean {
    return useContext(PhoneComposerDockContext);
}
