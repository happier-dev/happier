import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';

import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';

import { createPqEnrolledTestAccount } from '../../src/testkit/auth';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { createStrictHomeGatewayFixture } from '../../src/testkit/tls/strictHomeGateway';
import { connectToStrictHomeGateway } from '../../src/testkit/tls/strictHomeGatewayClient';

const testDir = createRunDirs({ runLabel: 'core' }).testDir('account-service-client-certificate');
let gateway: Awaited<ReturnType<typeof createStrictHomeGatewayFixture>> | undefined;
let home: StartedServer | undefined;

beforeAll(async () => {
  const [homePort, protectedPort] = await Promise.all([reserveAvailablePort(), reserveAvailablePort()]);
  const homeUrl = `http://127.0.0.1:${homePort}`;
  // Account Service credentials use an origin-only canonical audience.
  const protectedHome = `https://127.0.0.1:${protectedPort}`;
  const startup = await Promise.allSettled([
    createStrictHomeGatewayFixture({ protectedPort, homeUrl, ordinaryHomeUrl: homeUrl })
      .then(fixture => { gateway = fixture; }),
    startServerLight({
      testDir,
      dbProvider: 'sqlite',
      port: homePort,
      extraEnv: {
        HAPPIER_PUBLIC_SERVER_URL: protectedHome,
        HAPPIER_CANONICAL_SERVER_URL: protectedHome,
        HAPPIER_AUTH_SIGN_IN_SERVICE_MODE: 'self',
        HAPPIER_FEATURE_AUTH_MTLS__ENABLED: '0',
      },
    }).then(fixture => { home = fixture; }),
  ]);
  const failures = startup.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
  if (failures.length) throw new AggregateError(failures, 'Strict Account Service fixture startup failed');
});

afterAll(async () => {
  await Promise.all([gateway?.stop(), home?.stop()]);
});

test.each(['unlinked', 'linked'] as const)(
  'uses the bound HTTPS client identity for the self-hosted Account Service Directory (%s Home)',
  async (journey) => {
    if (!gateway || !home) throw new Error('The strict Account Service fixture did not start');
    const protectedHome = gateway.origins.protected;
    const cliHomeDir = join(testDir, `account-service-certificate-${journey}`);
    await mkdir(cliHomeDir, { recursive: true, mode: 0o700 });
    const withA = await connectToStrictHomeGateway(gateway, 'protected', 'A');
    const features = await withA.requestJson<unknown>(`${protectedHome}/v1/features`);
    const homeId = FeaturesResponseSchema.parse(features.data).capabilities.serverIdentity.serverIdentityId;
    if (!homeId) throw new Error('The protected Home omitted its identity');
    const { auth } = await createPqEnrolledTestAccount(home.baseUrl, homeId);

    const ca = await readFile(gateway.serverCaPath, 'utf8');
    const originalCAs = getCACertificates('default');
    setDefaultCACertificates([...originalCAs, ca]);
    vi.stubEnv('HAPPIER_HOME_DIR', cliHomeDir);
    vi.stubEnv('HAPPIER_SERVER_URL', undefined);
    vi.stubEnv('HAPPIER_LOCAL_SERVER_URL', undefined);
    const { reloadConfiguration } = await import('../../../../apps/cli/src/configuration');
    try {
      reloadConfiguration();
      const { addServerProfile } = await import('../../../../apps/cli/src/server/serverProfiles');
      const { runCliAccountServiceSetupEntry } = await import('../../../../apps/cli/src/auth/accountService/cliAccountServiceSetupEntry');
      const profile = await addServerProfile({
        name: 'Strict Account Service Home',
        serverUrl: protectedHome,
        webappUrl: gateway.origins.protected,
        clientCertificate: {
          origin: gateway.origins.protected,
          certificatePath: gateway.identities.A.chainPath,
          keyPath: gateway.identities.A.keyPath,
        },
        use: true,
      });
      reloadConfiguration();
      const answers = ['s', 'k'];
      const unlinkedHomeIdentity = 'srv_missing_home';
      const outcome = await runCliAccountServiceSetupEntry({
        context: { kind: 'explicit', target: { kind: 'saved_profile', profileRef: profile.id } },
        ...(journey === 'unlinked'
          ? { intent: { kind: 'enter', target: { kind: 'explicit', homeServerIdentityId: unlinkedHomeIdentity } } as const }
          : {}),
        promptInputFn: async () => answers.shift() ?? 'x',
        promptSecretInputFn: async () => formatRecoveryKey(auth.accountSigningSeed),
      });
      if (journey === 'unlinked') {
        expect(outcome).toEqual({ kind: 'explicit_target_not_linked', homeServerIdentityId: unlinkedHomeIdentity });
      } else {
        expect(outcome).toMatchObject({ kind: 'home_material_required', homeServerIdentityId: homeId, reason: 'missing_material' });
        if (outcome.kind !== 'home_material_required') throw new Error('The linked Home was not enrolled');
        const { readStoredCredentialCustodyForServerId } = await import('../../../../apps/cli/src/persistence');
        expect(await readStoredCredentialCustodyForServerId(outcome.profileId)).toMatchObject({ token: expect.any(String) });
      }
      const port = Number(new URL(protectedHome).port);
      const observations = await gateway.observations();
      expect(observations).toEqual(expect.arrayContaining([
        expect.objectContaining({ port, peer: 'A', method: 'POST', route: 'auth', status: 200 }),
        expect.objectContaining({ port, peer: 'A', method: 'GET', route: 'other', status: 200 }),
      ]));
    } finally {
      vi.unstubAllEnvs();
      setDefaultCACertificates(originalCAs);
      reloadConfiguration();
    }
  },
);
