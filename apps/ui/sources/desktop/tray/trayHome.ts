import { setActiveServerAndSwitch } from '@/sync/domains/server/activeServerSwitch';
import { readHomeAddressSelection } from '@/sync/domains/server/homeAddressSelection';
import { resolveSavedServerProfileByUrl, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import type { ConnectHomeAtAddressResult } from '@/sync/ops/home/connectHomeAtAddress';

type TrayHomeOpenResult = 'opened' | 'ambiguous'
    | Exclude<ConnectHomeAtAddressResult, { kind: 'connected' | 'unreachable' | 'declined' }>;

export async function openHomeFromTrayRow(relayUrl: string, refreshAuth: () => Promise<void>): Promise<TrayHomeOpenResult> {
    const openProfile = async (serverId: string): Promise<'opened'> => {
        await setActiveServerAndSwitch({ serverId, scope: 'device', refreshAuth });
        return 'opened';
    };
    const exact = resolveSavedServerProfileByUrl(relayUrl);
    if (exact.kind === 'ambiguous') return 'ambiguous';
    if (exact.kind === 'resolved') return openProfile(exact.profile.id);

    const resolution = resolveSavedServerProfileByUrl(relayUrl, {
        includeCanonicalServerUrl: true,
        includeAnnouncedEndpoints: true,
    });
    if (resolution.kind === 'ambiguous') return 'ambiguous';

    const saved = resolution.kind === 'resolved' ? resolution.profile : undefined;
    const choice = saved ? readHomeAddressSelection(saved) : undefined;
    if (saved && choice && choice.selectedBy !== 'automatic' && saved.descriptorProvenance !== 'advisory-only') {
        return openProfile(saved.id);
    }

    const { connectHomeAtAddress } = await import('@/sync/ops/home/connectHomeAtAddress');
    const connection = await connectHomeAtAddress({
        serverUrl: relayUrl,
        source: 'url',
        expectedServerIdentityId: saved?.serverIdentityId ?? undefined,
        // Open selects this Home's saved address. A newly advertised main address needs its own confirmation.
        confirmCanonicalUrl: async ({ advertisedUrl }) => Boolean(
            saved?.serverIdentityId && saved.descriptorProvenance !== 'advisory-only' && !advertisedUrl,
        ),
    });
    switch (connection.kind) {
        case 'connected':
            return openProfile(connection.profile.id);
        case 'declined':
            return saved ? openProfile(saved.id) : 'ambiguous';
        case 'unreachable': {
            // Keep offline Open available for a service the app has not saved yet.
            const profile = saved ?? await upsertServerProfile({ serverUrl: relayUrl, source: 'url' });
            return openProfile(profile.id);
        }
        default:
            return connection;
    }
}
