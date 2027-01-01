import { createContext, useContext } from 'react';

/** What the Session's composer shows docked under an open file: itself, only the question it holds, or nothing yet. */
export type PhoneComposerDock = 'composer' | 'question' | 'hidden';

export const PhoneComposerDockContext = createContext<PhoneComposerDock | false>(false);

export function usePhoneComposerDock(): boolean {
    return useContext(PhoneComposerDockContext) !== false;
}

/** The question stands under the file alone; the message field stays live out of sight. */
export function usePhoneComposerDockAsksOnly(): boolean {
    return useContext(PhoneComposerDockContext) === 'question';
}
