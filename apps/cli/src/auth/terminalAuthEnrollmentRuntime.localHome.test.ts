import { networkInterfaces } from 'node:os';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { HomeApplicationOriginV1Schema, type HomeConnectionDescriptorV1 } from '@happier-dev/protocol';
import { classifyIrohHomeCarrierFailure, createNodeIrohHomeTunnelSession, loadIrohNodeNative } from '@happier-dev/iroh-native/node';

import { createAuthenticatedTestApp } from '../../../server/sources/app/api/testkit/sqliteFastify';
import { featuresRoutes } from '../../../server/sources/app/api/routes/features/featuresRoutes';
import { createLightSqliteHarness } from '../../../server/sources/testkit/lightSqliteHarness';
import { reloadConfiguration } from '@/configuration';
import { observeServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { resolveSavedCliHomeEnrollmentSelection } from '@/server/homeTarget';
import { adoptServerProfileHomeConnectionDescriptor, getServerProfile, setServerProfileEndpointsById } from '@/server/serverProfiles';
import { withTempDir } from '@/testkit/fs/tempDir';

import { acquireTerminalAuthEnrollmentRuntime } from './terminalAuthEnrollmentRuntime';

const identity = 'srv_terminal_local_home';
const privateAddress = Object.values(networkInterfaces()).flat().find((entry) => entry?.family === 'IPv4'
  && !entry.internal && HomeApplicationOriginV1Schema.safeParse(`http://${entry.address}`).success)?.address;
let sqlite: Awaited<ReturnType<typeof createLightSqliteHarness>> | undefined;
let app: ReturnType<typeof createAuthenticatedTestApp> | undefined;
let port: number;

beforeAll(async () => {
  sqlite = await createLightSqliteHarness({
    tempDirPrefix: 'happier-terminal-local-home-',
    env: { HAPPIER_SERVER_IDENTITY_ID: identity },
  });
  app = createAuthenticatedTestApp();
  featuresRoutes(app, { resolveHomeHostFact: async () => ({ kind: 'unknown' }) });
  await app.listen({ host: privateAddress ? '0.0.0.0' : '127.0.0.1', port: 0 });
  const boundAddress = app.server.address();
  if (!boundAddress || typeof boundAddress === 'string') throw new Error('Expected the Home HTTP listener');
  port = boundAddress.port;
});

afterAll(async () => {
  try { await app?.close(); } finally { await sqlite?.close(); }
});

async function withSavedHome(input: Readonly<{
  canonicalUrl: string;
  localUrl?: string;
  endpoints?: HomeConnectionDescriptorV1['endpoints'];
}>, run: (target: Awaited<ReturnType<typeof resolveSavedCliHomeEnrollmentSelection>>['target']) => Promise<void>) {
  await withTempDir('happier-terminal-local-profile-', async (homeDir) => {
    vi.stubEnv('HAPPIER_HOME_DIR', homeDir);
    vi.stubEnv('HAPPIER_SERVER_URL', undefined);
    vi.stubEnv('HAPPIER_ACTIVE_SERVER_ID', undefined);
    vi.stubEnv('HAPPIER_HOME_CARRIER_POLICY', 'automatic');
    vi.stubEnv('HAPPIER_IROH_RELAY_POLICY', 'disabled');
    vi.stubEnv('NO_PROXY', [privateAddress, '127.0.0.1'].filter(Boolean).join(','));
    reloadConfiguration();
    try {
      const id = 'local-home';
      await setServerProfileEndpointsById({
        id, webappUrl: input.canonicalUrl, serverUrl: input.canonicalUrl,
        ...(input.localUrl ? { localServerUrl: input.localUrl } : {}),
      });
      const savedId = input.endpoints ? (await adoptServerProfileHomeConnectionDescriptor({
        expectedProfileId: id,
        descriptor: { v: 1, revision: 1, homeServerIdentityId: identity, canonicalServerUrl: input.canonicalUrl, endpoints: input.endpoints },
        observation: 'exact',
      })).profile.id : id;
      const profile = await getServerProfile(savedId);
      if (!profile) throw new Error('Expected a saved Home');
      await run((await resolveSavedCliHomeEnrollmentSelection(profile)).target);
    } finally {
      vi.unstubAllEnvs();
      reloadConfiguration();
    }
  });
}

async function expectHome(acquired: Awaited<ReturnType<typeof acquireTerminalAuthEnrollmentRuntime>>, carrier: 'https' | 'iroh') {
  expect(acquired.ok ? acquired.runtime.carrier : acquired.carrierFailure).toBe(carrier);
  if (!acquired.ok) return;
  try {
    await expect(observeServerFeaturesSnapshot({ serverUrl: acquired.runtime.runtimeOrigin })).resolves.toMatchObject({
      status: 'ready', features: { capabilities: { serverIdentity: { serverIdentityId: identity } } },
    });
  } finally { await acquired.close(); }
}

it.skipIf(!privateAddress).each([
  { name: 'URL-only private address', exact: false, loopback: false },
  { name: 'URL-only private address with a saved loopback route', exact: false, loopback: true },
  { name: 'exact private address', exact: true, loopback: false },
  { name: 'exact private address with a saved loopback route', exact: true, loopback: true },
])('reaches the local Home from a saved $name', async ({ exact, loopback }) => {
  const canonicalUrl = `http://${privateAddress}:${port}`;
  await withSavedHome({
    canonicalUrl, ...(loopback ? { localUrl: `http://127.0.0.1:${port}` } : {}),
    ...(exact ? { endpoints: [{ kind: 'https', url: canonicalUrl }] } : {}),
  }, async (target) => {
    await expectHome(await acquireTerminalAuthEnrollmentRuntime(target, target.preferredTransport), 'https');
  });
});

const loaded = loadIrohNodeNative();
it.skipIf(!loaded.available)('reaches the local Home from its saved Iroh-only descriptor', async () => {
  if (!loaded.available) throw new Error('Expected the Iroh addon');
  const native = loaded.native;
  const endpoint = await native.createEndpoint({
    relayPolicy: 'disabled', capProfile: 'homeInteractive',
  });
  try {
    await native.startHomeAcceptor({ endpointHandle: endpoint.endpointHandle, targetPort: port });
    const directAddresses = (await native.getEndpointStatus(endpoint.endpointHandle))?.directAddresses;
    if (!directAddresses?.length) throw new Error('Expected the Home Iroh endpoint to advertise its direct addresses');
    await withSavedHome({
      canonicalUrl: `http://127.0.0.1:${port}`,
      endpoints: [{ kind: 'iroh', endpointId: endpoint.endpointId, directAddresses: [...directAddresses] }],
    }, async (target) => {
      await expectHome(await acquireTerminalAuthEnrollmentRuntime(target, {
        createSession: async (input) => await createNodeIrohHomeTunnelSession({ ...input, native }),
        classifyFailure: classifyIrohHomeCarrierFailure,
      }), 'iroh');
    });
  } finally { await native.shutdownEndpoint({ endpointHandle: endpoint.endpointHandle }); }
});
