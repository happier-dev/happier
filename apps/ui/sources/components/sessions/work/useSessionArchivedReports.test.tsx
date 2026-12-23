import { afterEach, expect, it, vi } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionListQuerySourceHarness, waitForSessionListQueryState } from '@/dev/testkit/harness/sessionListQuerySourceHarness';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { refreshAuthenticatedServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';

import { useSessionArchivedReports } from './useSessionArchivedReports';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

afterEach(() => standardCleanup());

it('ends the archived reports wait when signed Features answers for another Home', async () => {
    const home = await createSessionListQuerySourceHarness({ serverIdentityId: 'srv_archived_reports_home' });
    const serverId = home.serverIds[0]!;
    try {
        await home.http.selectHomes([serverId]);
        home.http.answer(serverId, '/v1/features/authenticated', {
            body: createRootLayoutFeaturesResponse({
                capabilities: { serverIdentity: { serverIdentityId: 'srv_wrong_archived_reports_home' } },
                features: { sessions: { enabled: true, filteredListing: { enabled: true } } },
            }),
        });
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.origin(serverId), { serverId });
        if (!credentials) throw new Error('Expected the signed test Home credentials');
        expect(await refreshAuthenticatedServerFeaturesSnapshot({ serverId, credentials, force: true }))
            .toMatchObject({ status: 'error', reason: 'identity_conflict' });
        const reports = await renderHook(() => useSessionArchivedReports({ enabled: true, serverId, sessionId: 'lead' }));
        try {
            await waitForSessionListQueryState(() => expect(reports.getCurrent().loading).toBe(false));
            expect(reports.getCurrent().identityConflictServerId).toBe(serverId);
            expect(home.queryRequests).toHaveLength(0);
        } finally {
            await reports.unmount();
        }
    } finally {
        await home.dispose();
    }
});
