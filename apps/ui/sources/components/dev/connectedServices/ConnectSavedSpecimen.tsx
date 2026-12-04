import * as React from 'react';
import { View } from 'react-native';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';

import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { storage } from '@/sync/domains/state/storage';

/**
 * Dev-only specimen of the Connect sheet's saved accounts (owner-approved lab coherence-map-r2 saved-*): the real
 * Connect sheet, opened by its presenter, over fixture Vercel accounts placed in this device's profile view only.
 * `?frame=connected` (default) preselects a connected account, `signedOut` a signed-out one, `teams` the account whose
 * credential reached several Teams (`scopeSelection`), `empty` has none and opens on Add account. Nothing is written to the Home.
 */
const VERCEL = { pluginId: 'happier.machine.vercel', localId: 'vercel-account' } as const;
const account = (accountId: string, displayName: string, status: 'connected' | 'needs_reauth', scopeSelection?: unknown) =>
    QualifiedConnectedAccountProfileV4Schema.parse({
        ref: { service: VERCEL, accountId }, status, authenticationModeId: 'token', revisionSemantics: 'revisioned',
        credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationReady: true, configurationRevision: null, displayName,
        ...(scopeSelection ? { scopeSelection } : {}),
    });
const FIXTURES = [account('lab-personal', 'leeroy’s projects', 'connected'), account('lab-qa', 'happier-qa-deploy', 'needs_reauth'),
    account('lab-studio', 'Fathom Studio', 'connected', { selectedScopeId: 'team_studio', scopes: [
        { id: 'team_personal', label: 'leeroy’s projects', detail: 'Hobby' }, { id: 'team_studio', label: 'Fathom Studio', detail: 'Pro' }] })];

export function ConnectSavedSpecimen(props: Readonly<{ frame?: string }>) {
    const frame = props.frame ?? 'connected';
    const open = React.useCallback(() => {
        const state = storage.getState();
        const others = state.profile.connectedAccountsV4.filter((candidate) => candidate.ref.service.pluginId !== VERCEL.pluginId);
        state.applyProfile({ ...state.profile, connectedAccountsV4: frame === 'empty' ? others : [...others, ...FIXTURES] });
        const preselected = frame === 'signedOut' ? FIXTURES[1]! : frame === 'teams' ? FIXTURES[2]! : FIXTURES[0]!;
        void presentConnectSheet({ service: VERCEL, intent: 'link', ...(frame === 'empty' ? {} : { account: preselected.ref }) });
    }, [frame]);
    React.useEffect(() => { open(); }, [open]);
    return (
        <View style={{ padding: 24, alignItems: 'flex-start' }}>
            <RoundButton title="Connect Vercel" onPress={open} />
        </View>
    );
}
