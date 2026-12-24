import { describe, expect, it } from 'vitest';

const { homeShareLinkPath } = await import('./homeShareLinkPath');
const { setServerProfileIdentityForUrl, upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');

describe('homeShareLinkPath', () => {
    it('names a Home by its portable identity, and leaves out a Home this device knows only by its own id', async () => {
        const known = await upsertServerProfile({ name: 'Known Home', serverUrl: 'https://share-known.example.test' });
        await setServerProfileIdentityForUrl(known.serverUrl, 'srv_share_known');
        const local = await upsertServerProfile({ name: 'Local Home', serverUrl: 'https://share-local.example.test' });
        expect(['srv_share_known', known.id, local.id].map(serverId => homeShareLinkPath('/artifacts/doc', serverId))).toEqual([
            '/artifacts/doc?serverId=srv_share_known', '/artifacts/doc?serverId=srv_share_known', '/artifacts/doc']);
    });
});
