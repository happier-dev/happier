import * as React from 'react';
import { View } from 'react-native';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import { publishDaemonMergedProjectionInputs } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import { buildCacheKey, notifyDaemonMergedProjectionPublication, PROJECTION_CACHE,
    publishProjectionSummaries, type ProjectionCacheEntry } from '@/agents/backendCatalog/daemonMergedProjectionCache';
import { AppShellPluginUiProjectionValueProvider, useAppShellPluginUiProjection,
    type AppShellPluginUiProjectionValue } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ModalProvider } from '@/modal';
import { getMachineContributionRegistryProjectionRevision } from '@/sync/ops/machineContributionRegistryProjectionRevision';
import { getPreferredLanguage } from '@/text';
import { VERCEL_FIXTURE_REGISTRY, VercelFixtureSetupFlow } from './reconnectSheetFrames';

/**
 * Dev-only specimen of the Connect sheet's saved accounts (owner-approved lab coherence-map-r2 saved-*): the real
 * Connect sheet, opened by its presenter, over fixture Vercel accounts owned by this specimen.
 * `?frame=connected` (default) preselects a connected account, `signedOut` a signed-out one, `teams` the account whose
 * credential reached several Teams (`scopeSelection`), `empty` has none and opens on Add account. Nothing is written to the Home.
 */
const VERCEL = { pluginId: 'happier.machine.vercel', localId: 'vercel-account' } as const;
const FIXTURE_MACHINE_ID = 'connect-saved-specimen';
const selectAppShellProjection = (value: AppShellPluginUiProjectionValue) => value;
const AGENT_PROJECTION = PluginProjectionV2Schema.parse({ v: 2, generation: 1, agentsById: {
    release: { id: 'release', identity: { pluginId: 'happier.specimen.connect-saved', localId: 'release' },
        title: 'Release assistant', connectedAccounts: [{ purpose: 'deploy', service: VERCEL }] },
    preview: { id: 'preview', identity: { pluginId: 'happier.specimen.connect-saved', localId: 'preview' },
        title: 'Preview reviewer', connectedAccounts: [{ purpose: 'review', service: VERCEL }] },
} });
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
    const current = useAppShellPluginUiProjection(selectAppShellProjection);
    const [seededLifetime, setSeededLifetime] = React.useState<typeof current.accountLifetime>(null);
    const value = React.useMemo(() => ({ ...current, machineId: FIXTURE_MACHINE_ID }), [current]);
    React.useEffect(() => {
        const lifetime = current.accountLifetime;
        if (!lifetime?.isCurrent()) return;
        const serverId = current.serverId;
        const key = buildCacheKey(FIXTURE_MACHINE_ID, serverId);
        const inputs = publishDaemonMergedProjectionInputs({ projection: AGENT_PROJECTION });
        const entry = {
            kind: 'ready', inputs, fetchedAtMs: Date.now(),
            projectionRevision: getMachineContributionRegistryProjectionRevision({ machineId: FIXTURE_MACHINE_ID, serverId }),
            accountScope: lifetime.scope, targetServerId: serverId, locale: getPreferredLanguage(),
            summaries: publishProjectionSummaries(inputs),
            workflowActionCatalog: { current: null }, workflowEventCatalog: { current: null },
        } satisfies ProjectionCacheEntry;
        // The real cache and adapter own derivation. This isolated Machine key never replaces a live Machine's answer.
        PROJECTION_CACHE.set(key, entry);
        notifyDaemonMergedProjectionPublication(key);
        const cleanup = () => {
            if (PROJECTION_CACHE.get(key) !== entry) return;
            PROJECTION_CACHE.delete(key);
            notifyDaemonMergedProjectionPublication(key);
        };
        const retirement = lifetime.onRetire(cleanup);
        setSeededLifetime(lifetime);
        return () => { retirement.dispose(); cleanup(); };
    }, [current.accountLifetime, current.serverId]);
    return <AppShellPluginUiProjectionValueProvider value={value}><ModalProvider>
        {current.accountLifetime && seededLifetime === current.accountLifetime ? <ConnectSavedSpecimenOpener frame={props.frame} /> : null}
    </ModalProvider></AppShellPluginUiProjectionValueProvider>;
}

function ConnectSavedSpecimenOpener(props: Readonly<{ frame?: string }>) {
    const frame = props.frame ?? 'connected';
    const open = React.useCallback(() => {
        const preselected = frame === 'signedOut' ? FIXTURES[1]! : frame === 'teams' ? FIXTURES[2]! : FIXTURES[0]!;
        void presentConnectSheet({ service: VERCEL, intent: 'link', accountInventory: frame === 'empty' ? [] : FIXTURES,
            registry: VERCEL_FIXTURE_REGISTRY,
            renderServiceFlow: (_entry, target, onClose) => <VercelFixtureSetupFlow
                key={target.kind} initial="oauth" onClose={onClose} onComplete={onClose} />,
            ...(frame === 'empty' ? {} : { account: preselected.ref }) });
    }, [frame]);
    React.useEffect(() => { open(); }, [open]);
    return (
        <View style={{ padding: 24, alignItems: 'flex-start' }}>
            <RoundButton title="Connect Vercel" onPress={open} />
        </View>
    );
}
