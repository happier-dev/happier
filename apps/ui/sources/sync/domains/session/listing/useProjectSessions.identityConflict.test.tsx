import { afterEach, expect, it, vi } from 'vitest';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionListQuerySourceHarness, waitForSessionListQueryState } from '@/dev/testkit/harness/sessionListQuerySourceHarness';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { refreshAuthenticatedServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';

import { useProjectSessions } from './useProjectSessions';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

afterEach(() => standardCleanup());

it('shows a settled Home identity refusal through the Project Sessions roster', async () => {
    const home = await createSessionListQuerySourceHarness({ serverIdentityId: 'srv_project_sessions_home' });
    const serverId = home.serverIds[0]!;
    try {
        await home.http.selectHomes([serverId]);
        home.http.answer(serverId, '/v1/features/authenticated', {
            body: createRootLayoutFeaturesResponse({
                capabilities: { serverIdentity: { serverIdentityId: 'srv_wrong_project_sessions_home' } },
                features: { sessions: { enabled: true, filteredListing: { enabled: true, projectSelectorVersion: 1 } } },
            }),
        });
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.origin(serverId), { serverId });
        if (!credentials) throw new Error('Expected the signed test Home credentials');
        expect(await refreshAuthenticatedServerFeaturesSnapshot({ serverId, credentials, force: true }))
            .toMatchObject({ status: 'error', reason: 'identity_conflict' });
        const sessions = await renderHook(() => useProjectSessions({ serverId, projectKey: 'project' }));
        try {
            await waitForSessionListQueryState(() => expect(sessions.getCurrent()).toMatchObject({
                identityConflictServerId: resolveServerProfileScopeIdForIdentifier(serverId), items: [],
            }));
            expect(home.queryRequests).toHaveLength(0);
        } finally {
            await sessions.unmount();
        }
    } finally {
        await home.dispose();
    }
});
