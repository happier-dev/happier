import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import axios from 'axios';
import { expect, it, vi } from 'vitest';

import { dispatchCli } from '@/cli/dispatch';
import { reloadConfiguration } from '@/configuration';
import { createRequesterSessionCredentialCustody } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { buildDaemonOwnedSpawnChildEnv } from '@/daemon/spawn/daemonOwnedSpawnChildEnvironment';
import '@/diagnostics/bugReportCommandCore';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { updateSettings, writeCredentialsTokenOnlyForServerId } from '@/persistence';
import { deriveServerIdFromUrl } from '@/server/serverId';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { seedTestServerProfile } from '@/testkit/serverProfiles';

const activeUrl = 'https://first.example.test/home-a';
const otherUrl = 'https://second.example.test/home-b';
const sameOriginUrl = 'https://first.example.test/home-b';
const unsignedUrl = 'https://third.example.test/preview';
const legacyGatewayRoot = 'https://first.example.test';
const legacyProfileId = deriveServerIdFromUrl(legacyGatewayRoot);
const movedUrl = 'https://fourth.example.test/old-path';
const localUrl = 'https://fourth.example.test';

type CredentialLabel = 'first' | 'second' | 'invocation' | 'requester' | 'none';
type ReportCase = {
  name: string;
  prefix?: string[];
  target: string;
  credential: CredentialLabel;
  environmentHome?: true;
  publicAlias?: string;
  environmentIdOnly?: 'saved' | 'unknown';
  requester?: true;
  noActiveHome?: true;
  session?: true;
  savedUrlChange?: 'moved' | 'local';
  movedDaemonHome?: true;
};

const cases: ReportCase[] = [
  { name: 'the active Home by default', target: activeUrl, credential: 'first' },
  { name: 'no active Home', target: activeUrl, credential: 'none', noActiveHome: true },
  { name: 'the chosen saved Home', prefix: ['--server', 'home-b'], target: otherUrl, credential: 'second' },
  { name: 'the chosen path on the same origin', prefix: ['--server', 'home-b'], target: sameOriginUrl, credential: 'second' },
  { name: 'an address without a saved sign-in', prefix: ['--server-url', unsignedUrl], target: unsignedUrl, credential: 'none' },
  { name: 'a gateway root whose legacy id belongs to a saved path', prefix: ['--server-url', legacyGatewayRoot], target: activeUrl, credential: 'first', session: true },
  { name: 'a saved Home selected only by environment ID', target: otherUrl, credential: 'second', environmentIdOnly: 'saved', session: true },
  { name: 'an unknown Home selected only by environment ID', target: activeUrl, credential: 'none', environmentIdOnly: 'unknown' },
  { name: 'a saved local route with a foreign public address', target: otherUrl, credential: 'second', publicAlias: unsignedUrl },
  { name: 'the environment Home with an API token', target: otherUrl, credential: 'invocation', environmentHome: true },
  { name: 'the environment Home with stored sign-in and a Session', target: otherUrl, credential: 'second', environmentHome: true, session: true },
  { name: 'the environment Home with a requester Session sign-in', target: otherUrl, credential: 'requester', environmentHome: true, requester: true, session: true },
  { name: 'a different Home from the requester Session', prefix: ['--server', 'home-a'], target: activeUrl, credential: 'none', environmentHome: true, requester: true, session: true },
  { name: 'the old URL of a moved Home', prefix: ['--server-url', movedUrl], target: otherUrl, credential: 'second', savedUrlChange: 'moved', session: true },
  { name: 'the old URL of a moved Home from the environment', target: movedUrl, credential: 'none', environmentHome: true, savedUrlChange: 'moved', session: true },
  { name: 'a Session child after the saved Home moves with stored sign-in', target: otherUrl, credential: 'second', savedUrlChange: 'moved', movedDaemonHome: true, session: true },
  { name: 'a Session child after the saved Home moves with requester sign-in', target: otherUrl, credential: 'requester', savedUrlChange: 'moved', movedDaemonHome: true, requester: true, session: true },
  { name: 'the saved local route of a Home', prefix: ['--server-url', localUrl], target: localUrl, credential: 'second', savedUrlChange: 'local' },
];

it.each(cases)('routes a report for $name', async ({
  prefix = [], target, credential, environmentHome, publicAlias, environmentIdOnly, requester, session, savedUrlChange, movedDaemonHome, noActiveHome,
}) => {
  const env = createEnvKeyScope([
    'HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL',
    'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_WEBAPP_URL', 'HAPPIER_TOKEN', 'HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID',
    'HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE', 'HAPPIER_SESSION_REQUESTER_SESSION_ID',
  ]);
  try {
    await withTempDir('happier-bug-report-home-', async homeDir => {
      env.patch({
        HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined, HAPPIER_LOCAL_SERVER_URL: undefined,
        HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_WEBAPP_URL: undefined,
        HAPPIER_TOKEN: undefined, HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: undefined,
        HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: undefined, HAPPIER_SESSION_REQUESTER_SESSION_ID: undefined,
      });
      reloadConfiguration();
      resetServerFeaturesClientForTests();
      const activeId = prefix.includes(legacyGatewayRoot) ? legacyProfileId : 'home-a';
      const savedUrl = target === sameOriginUrl ? sameOriginUrl : otherUrl;
      await seedTestServerProfile({ id: activeId, homeId: 'srv_report_a', serverUrl: activeUrl });
      const requestedUrl = savedUrlChange === 'moved' ? movedUrl : target;
      const savedId = savedUrlChange ? deriveServerIdFromUrl(requestedUrl) : 'home-b';
      const setSavedHome = async (serverUrl: string, localServerUrl?: string) => {
        const args = ['server', 'set', '--server-id', savedId, '--server-url', serverUrl, '--no-use',
          ...(localServerUrl ? ['--local-server-url', localServerUrl] : [])];
        await dispatchCli({ args, rawArgv: ['happier', ...args], terminalRuntime: null });
      };
      if (savedUrlChange) {
        await setSavedHome(savedUrlChange === 'moved' ? requestedUrl : savedUrl, savedUrlChange === 'local' ? requestedUrl : undefined);
      } else {
        await seedTestServerProfile({ id: savedId, homeId: 'srv_report_b', serverUrl: savedUrl });
      }
      await updateSettings(settings => ({ ...settings, activeServerId: noActiveHome ? '' : activeId }));
      reloadConfiguration();

      const firstCredential = 'fixture-first';
      const secondCredential = 'fixture-second';
      const invocationCredential = `hap_v1_11111111-1111-4111-8111-111111111111_${'A'.repeat(43)}`;
      const requesterCredential = 'fixture-requester';
      await writeCredentialsTokenOnlyForServerId(activeId, { token: firstCredential });
      await writeCredentialsTokenOnlyForServerId(savedId, { token: secondCredential });
      let movedChildEnv: ReturnType<typeof buildDaemonOwnedSpawnChildEnv> | undefined;
      if (movedDaemonHome) {
        env.patch({ HAPPIER_SERVER_URL: requestedUrl, HAPPIER_ACTIVE_SERVER_ID: savedId });
        reloadConfiguration();
        movedChildEnv = buildDaemonOwnedSpawnChildEnv();
        expect(movedChildEnv.HAPPIER_PUBLIC_SERVER_URL).toBe(requestedUrl);
        expect(movedChildEnv.HAPPIER_ACTIVE_SERVER_ID).toBe(savedId);
        env.patch({ HAPPIER_SERVER_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
        reloadConfiguration();
      }
      if (savedUrlChange === 'moved') await setSavedHome(savedUrl);
      if (movedChildEnv) {
        env.patch(movedChildEnv);
        reloadConfiguration();
      }
      if (environmentIdOnly) {
        env.patch({ HAPPIER_ACTIVE_SERVER_ID: environmentIdOnly === 'saved' ? savedId : 'not-saved' });
        reloadConfiguration();
      }
      if (environmentHome) {
        env.patch({ HAPPIER_SERVER_URL: requester ? savedUrl : target });
        reloadConfiguration();
      }
      if (publicAlias) {
        env.patch({ HAPPIER_PUBLIC_SERVER_URL: publicAlias, HAPPIER_LOCAL_SERVER_URL: target });
        reloadConfiguration();
      }
      if (credential === 'invocation') env.patch({ HAPPIER_TOKEN: invocationCredential });
      if (requester) {
        const sessionId = 'requester-session';
        const custody = await createRequesterSessionCredentialCustody({
          happyHomeDir: homeDir, sessionId,
          attribution: { serverId: savedId, accountId: 'requester', machineId: 'machine', installationId: 'installation' },
          credentials: { token: requesterCredential, encryption: null },
        });
        env.patch({
          ...(movedChildEnv ?? buildDaemonOwnedSpawnChildEnv()),
          HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: custody.path,
          HAPPIER_SESSION_REQUESTER_SESSION_ID: sessionId,
        });
        reloadConfiguration();
      }

      const label = (authorization: string | null): CredentialLabel | 'unexpected' => {
        if (authorization === null) return 'none';
        if (authorization === `Bearer ${firstCredential}`) return 'first';
        if (authorization === `Bearer ${secondCredential}`) return 'second';
        if (authorization === `Bearer ${invocationCredential}`) return 'invocation';
        if (authorization === `Bearer ${requesterCredential}`) return 'requester';
        return 'unexpected';
      };
      const received: Array<{ url: string; credential: string }> = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = new URL(String(input));
        url.search = '';
        const authorization = new Headers(init?.headers).get('authorization');
        received.push({ url: String(url), credential: label(authorization) });
        return Response.json({}, { status: 404 });
      });
      const sessionRequests: typeof received = [];
      vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        const headers = config?.headers;
        const authorization = headers?.Authorization ?? headers?.authorization;
        sessionRequests.push({ url, credential: label(typeof authorization === 'string' ? authorization : null) });
        if (new URL(url).pathname.endsWith('/v1/account/encryption/currentness')) {
          return { status: 200, data: createAccountEncryptionCurrentnessFixture(), headers: {} };
        }
        return { status: 404, data: {}, headers: {} };
      });

      const outputPath = join(homeDir, 'report.json');
      const args = [...prefix, 'bug-report', '--title', 'Report title', '--summary', 'Report summary',
        ...(session ? ['--session-id', 'report-session'] : []),
        '--include-diagnostics', '--include-daemon-logs', '--accept-privacy-notice', '--export', outputPath];
      const runReport = () => dispatchCli({ args, rawArgv: ['happier', ...args], terminalRuntime: null });
      if (noActiveHome || environmentIdOnly === 'unknown') {
        const errorOutput = vi.spyOn(console, 'error').mockImplementation(() => {});
        const exit = new Error('CLI exited');
        const exitProcess = vi.spyOn(process, 'exit').mockImplementation(() => { throw exit; });
        await expect(runReport()).rejects.toBe(exit);
        expect(exitProcess).toHaveBeenCalledWith(1);
        expect(errorOutput).toHaveBeenCalledWith(expect.stringContaining('No Home is active now.'));
        if (environmentIdOnly === 'unknown') {
          expect(errorOutput).toHaveBeenCalledWith(expect.stringMatching(/unset HAPPIER_ACTIVE_SERVER_ID/i));
        } else {
          expect(errorOutput).toHaveBeenCalledWith(expect.stringContaining('happier server use'));
        }
        expect(received).toEqual([]);
        expect(sessionRequests).toEqual([]);
        return;
      }
      await runReport();
      expect(received).toEqual([
        { url: `${publicAlias ?? target}/v1/features`, credential: 'none' },
        ...(credential !== 'none' ? [{ url: `${target}/v1/diagnostics/bug-report-snapshot`, credential }] : []),
      ]);
      if (session && credential !== 'none') {
        expect(sessionRequests).toContainEqual({ url: `${target}/v1/account/encryption/currentness`, credential });
        for (const request of sessionRequests) {
          expect(request.url).toMatch(`${target}/`);
          expect(request.credential).toBe(credential);
        }
      } else {
        expect(sessionRequests).toEqual([]);
      }
      const exported = JSON.parse(await readFile(outputPath, 'utf8'));
      const reportedUrl = new URL(publicAlias ?? target).href;
      expect(exported).toMatchObject({
        environment: { serverUrl: reportedUrl },
        form: { environment: { serverUrl: reportedUrl } },
      });
    });
  } finally {
    vi.restoreAllMocks();
    resetServerFeaturesClientForTests();
    env.restore();
    reloadConfiguration();
  }
});
