import { afterEach, expect, it } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { adoptServerProfileHomeConnectionDescriptor, setServerProfileEndpointsById } from '@/server/serverProfiles';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { formatPublishedDaemonHomeRoute } from './homeRouteStatus';

const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
  'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
afterEach(() => { env.restore(); reloadConfiguration(); });

it.each([
  { entry: 'without a connection record', record: false, commands: ['happier server use saved', 'happier auth logout'] },
  { entry: 'with a connection record', record: true,
    commands: ['happier --server saved auth logout', 'happier server remove saved --force', 'happier server set --server-url http://127.0.0.1:3005'] },
])('names the commands that replace an entry $entry, sign-out first', async ({ record, commands }) => {
  await withTempDir('happier-home-route-status-', async homeDir => {
    env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
      HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
    reloadConfiguration();
    const serverUrl = 'http://127.0.0.1:3005';
    await setServerProfileEndpointsById({ id: 'saved', serverUrl, webappUrl: serverUrl, use: true });
    if (record) {
      await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: 'saved', observation: 'exact', descriptor: { v: 1,
        homeServerIdentityId: 'srv_old', canonicalServerUrl: serverUrl, revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] } });
    }
    reloadConfiguration();
    const text = await formatPublishedDaemonHomeRoute({ carrier: null, waitingReason: 'home_identity_mismatch' });
    expect([...text.matchAll(/"(happier [^"]+)"/gu)].map(match => match[1])).toEqual(commands);
  });
});
