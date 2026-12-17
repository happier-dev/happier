import * as React from 'react';

import { UnboundSessionHomeScopeCard } from '@/components/sessions/access/UnboundSessionHomeScopeCard';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import {
    ServerCredentialAccountScopeBindingProvider,
    useServerCredentialAccountScopeBinding,
    type ServerCredentialAccountScopeBinding,
} from '@/sync/domains/scope/useServerCredentialAccountScopes';

const RESOLVING = Object.freeze({ kind: 'resolving' } as const);

/** An explicit Home resolves its credential before mounting any Artifact reader. */
export function AddressedArtifactRoute(props: Readonly<{
    serverId: string;
    children: (binding: ServerCredentialAccountScopeBinding) => React.ReactElement;
}>): React.ReactElement {
    const state = useServerCredentialAccountScopeBinding(props.serverId);
    if (state.binding) {
        return <ServerCredentialAccountScopeBindingProvider key={serverAccountScopeKeySuffix(state.binding.scope)}
            serverId={props.serverId} state={state}>
            {props.children(state.binding)}
        </ServerCredentialAccountScopeBindingProvider>;
    }
    // A rechecked credential keeps its resolution without a binding until the new read settles.
    return <UnboundSessionHomeScopeCard testIDPrefix="addressed-artifact" serverId={props.serverId}
        resolution={state.resolution.kind === 'bound' ? RESOLVING : state.resolution} />;
}
