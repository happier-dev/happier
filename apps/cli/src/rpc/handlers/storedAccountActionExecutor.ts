import { isDeepStrictEqual } from 'node:util';

import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { getDaemonMachineAdmissionTransport } from '@/daemon/machineAdmissionTransport';
import { readSettingsWithServerProfileObservations, sameStoredCredentials, type StoredCredentials } from '@/persistence';
import { resolveObservedServerProfileUrls } from '@/server/serverProfileObservationsFile';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

/** A registered RPC surface can reuse its graph after reselecting live custody for the call. */
export function createRegisteredStoredAccountActionExecutor() {
    const build = (credentials: StoredCredentials) => createCliActionExecutorFromCredentials({ credentials });
    const readHome = async (serverId: string) => {
        try {
            const profile = (await readSettingsWithServerProfileObservations()).servers?.[serverId];
            if (!profile) return null;
            return {
                serverId,
                origin: resolveServerHttpBaseUrl(),
                ...resolveObservedServerProfileUrls(profile, profile.homeConnectionDescriptor),
                descriptor: profile.homeConnectionDescriptor,
                descriptorAuthority: profile.homeConnectionDescriptorAuthority,
            };
        } catch {
            // A missing revision makes this invocation ineligible for graph reuse.
            return null;
        }
    };
    let retained: Readonly<{
        credentials: StoredCredentials;
        home: NonNullable<Awaited<ReturnType<typeof readHome>>>;
        machineTransport: ReturnType<typeof getDaemonMachineAdmissionTransport>;
        settingsLifetime: number;
        executor: ReturnType<typeof build>;
    }> | undefined;

    const read = async (credentials: StoredCredentials) => {
        // Requester custody and an ambient Settings snapshot can carry their own
        // operation scope. Neither belongs in a registered surface's graph.
        const home = credentials.requesterSessionCredentialScope ? null : await readHome(configuration.activeServerId);
        if (!home || home.serverId !== configuration.activeServerId || getActiveAccountSettingsSnapshot()) {
            retained = undefined;
            return build(credentials);
        }
        const machineTransport = getDaemonMachineAdmissionTransport(home.serverId);
        const settingsLifetime = getActiveAccountSettingsSnapshotLifetimeToken();
        if (retained && sameStoredCredentials(credentials, retained.credentials)
            && isDeepStrictEqual(home, retained.home) && retained.machineTransport === machineTransport
            && retained.settingsLifetime === settingsLifetime) {
            return retained.executor;
        }
        const executor = build(credentials);
        retained = { credentials, home, machineTransport, settingsLifetime, executor };
        return executor;
    };
    return {
        read,
        clear() { retained = undefined; },
    };
}
