import * as React from 'react';

import { HomeCredentialUnreadableCard } from '@/components/sessions/access/UnboundSessionHomeScopeCard';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import {
    ServerCredentialAccountScopeBindingProvider,
    useServerCredentialAccountScopeBinding,
    type ServerCredentialAccountScopeBinding,
} from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';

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
    if (state.resolution.kind === 'resolving') return <SurfaceStateCard kind="loading" title={t('common.loading')} />;
    if (state.resolution.kind === 'unavailable') {
        return <HomeCredentialUnreadableCard serverId={props.serverId} testID="addressed-artifact-home-unavailable" />;
    }
    return <SurfaceStateCard kind="empty" title={t('artifacts.notFound')} />;
}
