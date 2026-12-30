import * as React from 'react';

export const PageOwnedNewSessionPathContext = React.createContext<string | null>(null);

export function usePageOwnedNewSessionPath(): string | null {
    return React.useContext(PageOwnedNewSessionPathContext);
}
