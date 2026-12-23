import * as React from 'react';

import { UnboundSessionHomeScopeCard } from '@/components/sessions/access/UnboundSessionHomeScopeCard';
import { NavigationChromeTitle } from '@/components/ui/layout/navigationTitleChrome';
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
    /** The page's own name for the phone header once a refusal settles; a host that titles itself omits it. */
    refusalTitle?: string;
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
    const resolution = state.resolution.kind === 'bound' ? RESOLVING : state.resolution;
    const card = <UnboundSessionHomeScopeCard testIDPrefix="addressed-artifact" serverId={props.serverId} resolution={resolution} />;
    // Until the Home answers the header stays unnamed (G3b); a settled refusal names what the page is, the card says why.
    return props.refusalTitle !== undefined && resolution.kind !== 'resolving'
        ? <><NavigationChromeTitle title={props.refusalTitle} pageTitle={props.refusalTitle} />{card}</> : card;
}
