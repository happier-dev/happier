import * as React from 'react';

/** Retained dialogs own presentation separately from their open and close lifecycle. A picker only hears its links open. */
export const ModalRoutePresentationContext = React.createContext<Readonly<{
    suspended?: boolean;
    hasDeparture?: boolean;
    willNavigate(href: string): void;
}> | null>(null);
