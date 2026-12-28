import * as React from 'react';
import { resolveServerAccountReadContext, type ServerAccountReadContext } from '@/sync/api/account/serverAccountReadContext';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

export function useServerAccountReadContext(authority: ServerAccountScopeLifetime | null | undefined): ServerAccountReadContext | null {
    const [qualified, setQualified] = React.useState<Readonly<{
        authority: ServerAccountScopeLifetime; context: ServerAccountReadContext;
    }> | null>(null);
    React.useEffect(() => {
        if (!authority?.isCurrent()) return;
        let mounted = true;
        void resolveServerAccountReadContext(authority.scope).then(context => {
            if (mounted && authority.isCurrent() && context?.accountLifetime.isCurrent()) {
                setQualified({ authority, context });
            }
        }, () => {});
        return () => { mounted = false; };
    }, [authority]);
    return authority?.isCurrent() && qualified?.authority === authority && qualified.context.accountLifetime.isCurrent()
        ? qualified.context : null;
}
