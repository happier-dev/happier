import { afterEach, describe, expect, it, vi } from 'vitest';

import { configuration, reloadConfiguration } from '@/configuration';
import { readSettings, updateSettings, writeCredentialsTokenOnly } from '@/persistence';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';

import { resolveDoctorRepairAuthContext } from './resolveDoctorRepairAuthContext';
import { buildDoctorRepairReport } from './buildDoctorRepairReport';
import { OLDER_HOME_MESSAGE, resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { findingHeadline } from '@/cli/commands/service/repair/prompts/_copy';
import { renderAuthentication } from '@/cli/commands/service/repair/sections/renderAuthentication';

describe('doctor repair auth context', () => {
  const envScope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
  afterEach(() => {
    envScope.restore();
    reloadConfiguration();
    vi.unstubAllGlobals();
    resetServerFeaturesClientForTests();
  });

  it.each([null, 'home-b'])('probes the selected profile %s without changing the terminal selection', async (targetServerId) => {
    await withTempDir('doctor-selected-home-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined, HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      reloadConfiguration();
      const profile = (id: string) => ({ id, name: id, serverUrl: `https://${id}.test`, localServerUrl: id === 'home-b' ? 'http://localhost:43123/' : undefined, webappUrl: `https://${id}.test`, createdAt: 0, updatedAt: 0, lastUsedAt: 0 });
      await updateSettings((current) => ({ ...current, activeServerId: 'home-a', servers: { ...current.servers, 'home-a': profile('home-a'), 'home-b': profile('home-b') } }));
      reloadConfiguration();
      await writeCredentialsTokenOnly({ token: 'token-home-a' });
      envScope.patch({ HAPPIER_ACTIVE_SERVER_ID: 'home-b', HAPPIER_SERVER_URL: 'https://home-b.test', HAPPIER_LOCAL_SERVER_URL: 'http://localhost:43999' });
      reloadConfiguration();
      await writeCredentialsTokenOnly({ token: 'token-home-b' });
      // Explicit scoped reports can target another Home than the process's runtime selection.
      if (targetServerId) {
        envScope.patch({ HAPPIER_ACTIVE_SERVER_ID: 'home-a', HAPPIER_SERVER_URL: 'https://home-a.test', HAPPIER_LOCAL_SERVER_URL: undefined });
        reloadConfiguration();
      }
      const fetchBoundary = vi.fn(async () => new Response(JSON.stringify({ id: 'account-b' }), { status: 200 }));
      vi.stubGlobal('fetch', fetchBoundary);
      const result = await resolveDoctorRepairAuthContext({ targetServerId });
      expect(result.authSignals).toEqual(expect.arrayContaining([
        expect.objectContaining({ serverId: 'home-b', isActive: true, credentialState: 'valid', machineRegistered: false }),
        expect.objectContaining({ serverId: 'home-a', isActive: false, credentialState: 'stored-unverified' }),
      ]));
      expect(result.activeServerUrl).toBe('https://home-b.test');
      expect(fetchBoundary).toHaveBeenCalledWith(`http://127.0.0.1:${targetServerId ? 43123 : 43999}/v1/account/profile?projection=self`, expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer token-home-b' }) }));
      expect(fetchBoundary).toHaveBeenCalledWith(`http://127.0.0.1:${targetServerId ? 43123 : 43999}/v1/features`, expect.anything());
      expect(fetchBoundary).toHaveBeenCalledTimes(2);
      expect((await readSettings()).activeServerId).toBe('home-a');
    });
  });

  it('reports the certificate failure for a stored sign-in in text and JSON', async () => {
    await withTempDir('doctor-home-tls-', async (homeDir) => {
      const origin = 'https://home-certificate.test';
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined, HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      reloadConfiguration();
      await updateSettings((current) => ({ ...current, activeServerId: 'home-cert', servers: { ...current.servers, 'home-cert': {
        id: 'home-cert', name: 'Home', serverUrl: origin, webappUrl: origin, createdAt: 0, updatedAt: 0, lastUsedAt: 0,
      } } }));
      reloadConfiguration();
      await writeCredentialsTokenOnly({ token: 'fixture-stored-sign-in' });
      vi.stubGlobal('fetch', async () => {
        throw new TypeError('fetch failed', { cause: Object.assign(new Error('private diagnostic'), { code: 'CERT_HAS_EXPIRED' }) });
      });
      const result = await resolveDoctorRepairAuthContext();
      expect(result.authSignals).toEqual(expect.arrayContaining([expect.objectContaining({
        serverId: 'home-cert', isActive: true, credentialState: 'unknown',
      })]));
      const report = await buildDoctorRepairReport({
        ...result,
        currentCli: { releaseChannel: 'dev', ringId: 'publicdev', version: '0.0.0', binaryPath: null, shim: 'hdev', invoker: 'happier', pathWinnerShim: null, pathWinnerResolvesToThisBinary: null },
        automaticStartup: [], currentlyRunning: [], localRelays: [],
        plan: { currentReleaseChannel: 'publicdev', existingServices: [], actions: [], manualWarnings: [] },
        currentServerId: configuration.activeServerId, preferredMode: 'user',
        latestRelayVersionForCurrentChannel: null, platform: 'linux', uid: null,
      });
      const text = renderAuthentication(report.authProfiles, report.hasAnyServerProfile).join('\n');
      expect(text).toContain(`This computer doesn’t trust the Home’s own certificate at ${origin}.`);
      expect(text).toContain('Ask the person who runs it.');
      expect(JSON.parse(JSON.stringify(report)).authProfiles).toEqual(expect.arrayContaining([
        expect.objectContaining({ connectionFailureMessage: expect.stringContaining(origin), credentialState: 'unknown' }),
      ]));
      expect(text).not.toContain('private diagnostic');
    });
  });

  it.each(['missing', 'invalid', 'valid', 'older-home'] as const)('offers executable repair guidance for a %s runtime-only Home without persisting a profile', async (scenario) => {
    const credentialState = scenario === 'older-home' ? 'valid' : scenario;
    await withTempDir('doctor-runtime-only-home-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: 'https://runtime-only.test', HAPPIER_LOCAL_SERVER_URL: 'http://localhost:43998', HAPPIER_WEBAPP_URL: undefined });
      reloadConfiguration();
      await updateSettings((current) => ({ ...current, servers: { ...current.servers, saved: {
        id: 'saved', name: 'Saved', serverUrl: 'https://saved.test', webappUrl: 'https://saved.test', createdAt: 0, updatedAt: 0, lastUsedAt: 0,
      } } }));
      if (credentialState !== 'missing') await writeCredentialsTokenOnly({ token: 'runtime-only-token' });
      const before = await readSettings();
      const fetchBoundary = vi.fn(async (url: string) => {
        if (url.endsWith('/v1/features')) {
          return scenario === 'older-home'
            ? Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_older_home' } } })
            : new Response(null, { status: 404 });
        }
        return Response.json({ id: 'runtime-account' }, { status: credentialState === 'invalid' ? 401 : 200 });
      });
      vi.stubGlobal('fetch', fetchBoundary);
      const result = await resolveDoctorRepairAuthContext();
      expect(result.authSignals).toEqual(expect.arrayContaining([
        expect.objectContaining({ serverId: configuration.activeServerId, serverUrl: 'https://runtime-only.test', isActive: true, credentialState }),
      ]));
      const report = await buildDoctorRepairReport({
        ...result,
        currentCli: { releaseChannel: 'dev', ringId: 'publicdev', version: '0.0.0', binaryPath: null, shim: 'hdev', invoker: 'happier', pathWinnerShim: null, pathWinnerResolvesToThisBinary: null },
        automaticStartup: [], currentlyRunning: [], localRelays: [],
        plan: { currentReleaseChannel: 'publicdev', existingServices: [], actions: [], manualWarnings: [] },
        currentServerId: configuration.activeServerId, preferredMode: 'user',
        latestRelayVersionForCurrentChannel: null, platform: 'linux', uid: null,
      });
      const text = renderAuthentication(report.authProfiles, report.hasAnyServerProfile).join('\n');
      expect(report.findings).toEqual(expect.arrayContaining([expect.objectContaining({
        kind: credentialState === 'valid' ? 'machine_not_registered_for_profile'
          : credentialState === 'invalid' ? 'auth_expired_for_active_profile' : 'auth_missing_for_profile',
        serverId: configuration.activeServerId, isRuntimeOnly: true,
      })]));
      if (scenario === 'older-home') {
        const headlines = report.findings.map(findingHeadline).join('\n');
        expect.soft(headlines).toContain(OLDER_HOME_MESSAGE);
        expect.soft(text).toContain(OLDER_HOME_MESSAGE);
        expect.soft(headlines).not.toContain('register');
        expect(text).not.toContain('happier daemon start');
      } else {
        expect(text).toContain(credentialState === 'valid' ? 'happier daemon start' : 'happier auth login');
      }
      expect(text).not.toContain(`--server ${configuration.activeServerId}`);
      expect(text).toContain('happier auth login --server saved');
      if (credentialState !== 'missing') expect(fetchBoundary).toHaveBeenCalledWith('http://127.0.0.1:43998/v1/account/profile?projection=self', expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer runtime-only-token' }) }));
      expect(await readSettings()).toEqual(before);
    });
  });
});
