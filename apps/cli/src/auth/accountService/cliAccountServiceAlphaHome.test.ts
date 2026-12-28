import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, vi } from 'vitest';

it('signs out the alpha CLI Account Service without touching the stable sign-in', async () => {
  const home = await mkdtemp(join(tmpdir(), 'happier-alpha-account-service-'));
  const stable = join(home, '.happier');
  const alpha = join(home, '.happier-alpha');
  vi.resetModules();
  const { setHappyHomeReleaseRing } = await import('@happier-dev/cli-common/firstPartyRuntime/resolveManagedCliReleaseChannel');
  const previous = setHappyHomeReleaseRing('alpha');
  try {
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    vi.stubEnv('HAPPIER_HOME_DIR', undefined);
    vi.stubEnv('HAPPIER_STACK_CLI_HOME_DIR', undefined);
    vi.stubEnv('HAPPIER_PUBLIC_RELEASE_CHANNEL', 'alpha');

    const { handleAuthServiceCommand } = await import('@/cli/commands/auth/service');
    const { createCliAccountServiceSessionOwner, resolveCliAccountServiceSessionRecordPath } =
      await import('./cliAccountServiceSession');
    const [stableSession, alphaSession] = await Promise.all([stable, alpha].map(async (happyHomeDir, index) => {
      await mkdir(happyHomeDir, { recursive: true, mode: 0o700 });
      const owner = createCliAccountServiceSessionOwner({ happyHomeDir });
      const endpoint = index === 0 ? 'https://stable.example.test' : 'https://alpha.example.test';
      const service = await owner.selectService({
        endpoint,
        canonicalServerUrl: endpoint,
        serverIdentityId: index === 0 ? 'srv_stable' : 'srv_alpha',
        advertisedMethods: { keyLoginAvailable: true, oauthProviderIds: [], preferredProvisionProviderId: null },
      });
      await owner.replaceCredential({ service, credential: { token: index === 0 ? 'stable-fixture' : 'alpha-fixture' } });
      return { owner, service };
    }));
    const stablePath = resolveCliAccountServiceSessionRecordPath(stable);
    const stableBefore = await readFile(stablePath);
    await handleAuthServiceCommand(['logout']);
    expect(await readFile(stablePath)).toEqual(stableBefore);
    await expect(alphaSession.owner.readCredential(alphaSession.service)).resolves.toBeNull();
    await expect(stableSession.owner.readCredential(stableSession.service)).resolves.toMatchObject({ token: 'stable-fixture' });
  } finally {
    setHappyHomeReleaseRing(previous);
    vi.unstubAllEnvs();
    vi.resetModules();
    await rm(home, { recursive: true, force: true });
  }
});
