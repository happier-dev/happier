import * as React from 'react';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const SessionViewerSourceAccountScope = React.createContext<ServerAccountScopeLifetime | null | undefined>(undefined);

/** Borrow the Session destination's (or standalone shell's) admitted Home/Account authority. */
export function SessionViewerSourceAccountScopeProvider(props: React.PropsWithChildren<Readonly<{
    accountLifetime: ServerAccountScopeLifetime | null;
}>>): React.ReactElement {
    return <SessionViewerSourceAccountScope.Provider value={props.accountLifetime}>
        {props.children}
    </SessionViewerSourceAccountScope.Provider>;
}

export function useSessionViewerSourceAccountLifetime(): ServerAccountScopeLifetime | null {
    return useSessionViewerSourceAccountAuthority() ?? null;
}

export function useSessionViewerSourceAccountAuthority(): ServerAccountScopeLifetime | null | undefined {
    return React.useContext(SessionViewerSourceAccountScope);
}

export function useSessionViewerSourceAccountScope(): ServerAccountScope | null | undefined {
    const authority = useSessionViewerSourceAccountAuthority();
    return authority === null ? null : authority?.scope;
}
