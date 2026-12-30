import { createHash, X509Certificate } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:https';
import { getCACertificates, setDefaultCACertificates, type TLSSocket } from 'node:tls';
import fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { ActionsSettingsV1Schema, normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { createActionExecutor, formatQualifiedPluginActionId } from '@happier-dev/protocol/actions';
import { createDeploymentApprovalScopeResolverV1 } from '@happier-dev/protocol';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';

import { findCompiledActionCliCommand } from '@/cli/actions/compiledCommands';
import { runCompiledActionCliCommand } from '@/cli/actions/executeCommand';
import { configuration, reloadConfiguration } from '@/configuration';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { writeCredentialsTokenOnly, writeCredentialsTokenOnlyForServerId } from '@/persistence';
import { addServerProfile, adoptServerProfileHomeConnectionDescriptor, setActiveServerProfileHomeConnectionDescriptor, setServerProfileClientCertificate } from '@/server/serverProfiles';
import { runWithServerProfileSelection } from '@/server/serverSelection';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { fetchWithConfiguredHomeTransport } from '@/utils/proxy/resolveHomeTransportForUrl';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { registerAccountArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { withTempDir } from '@/testkit/fs/tempDir';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { captureStdout } from '@/testkit/logger/captureOutput';
import { createPlainProjectAccountRefRow } from '@/workspaces/projectAccountRows.testkit';
import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { handleActionsCommand } from './actions';
import { handleAuthCommand } from './auth';

const terminal = vi.hoisted(() => ({ confirm: vi.fn<(question: string) => Promise<boolean>>(), interactive: true }));
vi.mock('@/terminal/prompts/promptConfirmYesNo', () => ({ promptConfirmYesNo: terminal.confirm }));
vi.mock('@/terminal/prompts/promptInput', async importOriginal => ({
  ...await importOriginal<typeof import('@/terminal/prompts/promptInput')>(),
  isInteractiveTerminal: () => terminal.interactive,
}));
vi.mock('ink', () => ({ render: vi.fn() }));
const nativeBoundary = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock('@happier-dev/iroh-native/node', async original => ({
  ...await original<typeof import('@happier-dev/iroh-native/node')>(),
  resolveIrohNodeAddonPath: () => import.meta.filename,
  loadIrohNodeNativeAtPath: nativeBoundary.load,
}));

afterEach(() => {
  terminal.interactive = true;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetInMemoryAccountSettingsContextForTests();
  reloadConfiguration();
  process.exitCode = undefined;
});

it.each([
  { operation: 'connect', policy: 'default', allow: true, entry: 'actions' },
  { operation: 'connect', policy: 'ask', allow: true, entry: 'actions' },
  { operation: 'connect', policy: 'ask', allow: true, entry: 'security' },
  { operation: 'replace', policy: 'ask', allow: false, entry: 'security' },
  { operation: 'disconnect', policy: 'default', allow: true, entry: 'security' },
  { operation: 'connect', policy: 'ask', allow: true, yes: true, entry: 'actions' },
  { operation: 'replace', policy: 'ask', allow: true, yes: true, entry: 'security' },
  // A script or an Agent's shell has no terminal to ask in; `--yes` or a saved permission is the answer there.
  { operation: 'connect', policy: 'default', allow: true, yes: true, headless: true, entry: 'actions' },
  { operation: 'replace', policy: 'allow', allow: true, headless: true, entry: 'actions' },
  { operation: 'disconnect', policy: 'default', allow: true, yes: true, headless: true, entry: 'security' },
  { operation: 'connect', policy: 'default', allow: false, headless: true, entry: 'actions' },
  { operation: 'disconnect', policy: 'ask', allow: true, yes: true, entry: 'security' },
  { operation: 'disconnect', policy: 'ask', allow: true, entry: 'security' },
  { operation: 'replace', policy: 'ask', allow: true, entry: 'actions' },
  { operation: 'replace', policy: 'allow', allow: true, entry: 'actions' },
  { operation: 'replace', policy: 'deny', allow: false, entry: 'actions' },
  { operation: 'replace', policy: 'ask', allow: true, losesClaimAcknowledgement: true, entry: 'actions' },
  { operation: 'disconnect', policy: 'ask', allow: true, entry: 'actions' },
  { operation: 'disconnect', policy: 'ask', allow: true, isLastRoute: true, entry: 'actions' },
] as const)('executes $operation through $entry with $policy', async scenario => {
  await withTempDir('happier-cli-certificate-action-', async homeDir => {
    const origin = 'https://account.test';
    const base = `${origin}/managed`;
    const yes = 'yes' in scenario ? ['--yes'] : [];
    terminal.interactive = !('headless' in scenario);
    const actionId = scenario.operation === 'disconnect' ? 'account.identity.disconnect' : 'account.identity.connect';
    const token = `e30.${Buffer.from(JSON.stringify({
      sub: 'account-1', sid: 'terminal-sign-in', tokenEpoch: 0,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
    })).toString('base64url')}.fixture`;
    vi.stubEnv('HAPPIER_HOME_DIR', homeDir);
    vi.stubEnv('HAPPIER_SERVER_URL', base);
    vi.stubEnv('HAPPIER_PUBLIC_SERVER_URL', base);
    vi.stubEnv('HAPPIER_WEBAPP_URL', base);
    vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_MODE', 'auto');
    vi.stubEnv('HAPPIER_TOKEN', undefined);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      features: {},
      capabilities: { serverIdentity: { serverIdentityId: 'srv_home' } },
    })));
    reloadConfiguration();
    await addServerProfile({ name: 'Account Home', serverUrl: base, webappUrl: base, use: true });
    const saved = await setActiveServerProfileHomeConnectionDescriptor({
      v: 1, homeServerIdentityId: 'srv_home', canonicalServerUrl: base, revision: 1,
      endpoints: [{ kind: 'https', url: base }],
    });
    const app = fastify();
    const events: string[] = [];
    let shownConfirmation: string | undefined;
    const verifiedName = 'Verified certificate holder';
    terminal.confirm.mockImplementation(async question => {
      if (scenario.operation !== 'disconnect') expect(question).toContain(verifiedName);
      shownConfirmation = question;
      events.push('review');
      return scenario.allow;
    });
    const actionsSettingsV1 = setActionApprovalOverride({
      settings: normalizeActionsSettingsV1({ v: 1, actions: scenario.policy === 'deny' ? { [actionId]: { enabled: false } } : {} }),
      actionId, surface: 'cli', approvalRequired: scenario.policy === 'default' || scenario.policy === 'deny' ? null : scenario.policy === 'ask',
    });
    app.get('/managed/v2/account/settings', async () => AccountSettingsV2GetResponseSchema.parse({
      version: 1, content: { t: 'plain', v: { actionsSettingsV1 } },
    }));
    let proofHash = '';
    app.post<{ Body: { purpose: string; proofHash: string } }>('/managed/v1/auth/mtls', async request => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      expect(request.body.purpose).toBe(`account_identity_${scenario.operation}`);
      proofHash = request.body.proofHash;
      events.push('preview');
      return { success: true, pending: 'pending-synthetic', intent: scenario.operation, identity: { displayName: verifiedName } };
    });
    app.post<{ Body: { purpose: string; code: string; proof: string } }>('/managed/v1/auth/mtls/claim', async (request, reply) => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      expect(request.body).toMatchObject({ purpose: `account_identity_${scenario.operation}`, code: 'pending-synthetic' });
      expect(createHash('sha256').update(request.body.proof).digest('hex')).toBe(proofHash);
      events.push('claim');
      if ('losesClaimAcknowledgement' in scenario) return reply.code(502).send({ error: 'bad_gateway' });
      return { success: true, connected: true };
    });
    app.delete('/managed/v1/connect/external/mtls', async (request, reply) => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      events.push('disconnect');
      if ('isLastRoute' in scenario) return reply.code(409).send({ error: 'identity-management-denied', reason: 'last_login_method' });
      return { success: true };
    });
    const restore = installAxiosFastifyAdapter({ app, origin });
    const output = captureStdout();
    try {
      await runWithServerProfileSelection(saved.id, async () => {
        await writeCredentialsTokenOnly({ token });
        if (scenario.entry === 'security') {
          await handleAuthCommand(['security', `${scenario.operation}-certificate`, ...yes, '--json']);
        } else {
          const input = scenario.operation === 'disconnect' ? { provider: 'mtls' } : { provider: 'mtls', intent: scenario.operation };
          await handleActionsCommand(['invoke', actionId, '--input-json', JSON.stringify(input), ...yes, '--json']);
        }
      });
      const unanswered = 'headless' in scenario && scenario.policy === 'default' && !yes.length;
      const expectedEvents = scenario.policy === 'deny' || unanswered ? []
        : scenario.operation === 'disconnect' ? [...(yes.length ? [] : ['review']), 'disconnect']
        : ['preview', ...(!yes.length && (scenario.policy === 'ask' || scenario.policy === 'default') ? ['review'] : []), ...(scenario.allow ? ['claim'] : [])];
      expect(events).toEqual(expectedEvents);
      if (scenario.operation === 'disconnect' && !yes.length) {
        expect(shownConfirmation).toMatch(/a Home allowing certificate enrollment.+could create a new Account/i);
      }
      const envelope = JSON.parse(output.text());
      if ('isLastRoute' in scenario) expect(envelope).toMatchObject({ ok: false, error: { code: 'last_login_method' } });
      else if ('losesClaimAcknowledgement' in scenario) expect(envelope).toMatchObject({ ok: false, error: { code: 'outcome_unknown' } });
      else if (scenario.policy === 'deny') expect(envelope).toMatchObject({ ok: false, error: { code: 'action_disabled' } });
      else if (unanswered) expect(envelope).toMatchObject({ ok: false, error: { code: 'action_interactive_review_required' } });
      else expect(envelope).toMatchObject({ ok: scenario.allow });
      expect(output.text()).not.toContain('pending-synthetic');
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });
});


it.each(['interactive', 'headless', 'selected files removed', 'focused files removed', 'URL-only selection',
  'deployment CI step', 'contributed Action discovery', 'filesystem upload', 'compiled local checkout', 'implicit copy destination'] as const)(
  'uses the selected Home transport at a shared TLS origin (%s)', async mode => {
    await withTempDir('happier-cli-selected-certificate-', async homeDir => {
      const previousCAs = getCACertificates('default');
      const [gateway, focused, selected] = await Promise.all([
        createEphemeralTlsServerFixture(),
        createEphemeralTlsServerFixture({ usage: 'client' }),
        createEphemeralTlsServerFixture({ usage: 'client' }),
      ]);
      const [key, cert, ca, focusedCa, selectedCa, focusedCert, selectedCert] = await Promise.all([
        readFile(gateway.privateKeyPath), readFile(gateway.leafCertificatePath), readFile(gateway.caCertificatePath, 'utf8'),
        readFile(focused.caCertificatePath), readFile(selected.caCertificatePath),
        readFile(focused.leafCertificatePath), readFile(selected.leafCertificatePath),
      ]);
      const peers = new Map([
        [new X509Certificate(focusedCert).fingerprint256, 'focused'],
        [new X509Certificate(selectedCert).fingerprint256, 'selected'],
      ]);
      const tokenFor = (account: string) => `e30.${Buffer.from(JSON.stringify({
        sub: account, sid: `terminal-${account}`, tokenEpoch: 0,
        provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
      })).toString('base64url')}.fixture`;
      const tokens = new Map([[`Bearer ${tokenFor('focused')}`, 'focused'], [`Bearer ${tokenFor('selected')}`, 'selected']]);
      const attempts: Array<{ mount: string; path: string; peer: string; account: string | undefined }> = [];
      const certificate = new Map([['focused', focused], ['selected', selected]]);
      const descriptor = (mount: string) => {
        const base = `${origin}/${mount}`;
        return { v: 1 as const, homeServerIdentityId: `srv_${mount}`, canonicalServerUrl: base, revision: 1,
          endpoints: [{ kind: 'https' as const, url: base }] };
      };
      const machinePath = '/v1/machines/holder';
      const grantPath = '/v1/machines/peer/mediation/route-grants';
      const workspaceListPath = `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`;
      const workspaces = ['focused', 'selected'].map((name) => createPlainProjectAccountRefRow({
        id: `checkout-${name}`, serverId: 'srv_selected', machineId: `machine-${name}`, rootPath: '/repo', createdAtMs: 1, projectKey: 'project',
      }));
      const pluginIntentPath = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'];
      const deployment = createDeploymentEnvironmentDetailV1();
      deployment.environment.serverId = 'srv_selected';
      deployment.environment.owner = { kind: 'account', accountId: 'selected' };
      deployment.content.definition = { kind: 'repository', ref: 'main', compose: { path: 'compose.yaml', profiles: [], services: ['app'] } };
      const artifactHome = fastify();
      const deploymentArtifactPath = `/v1/artifacts/${deployment.environment.contentArtifactId}`;
      if (mode === 'deployment CI step') {
        registerAccountArtifactRoutes(artifactHome, 'selected', { encryptionMode: 'plain' })
          .seed(deployment.environment.contentArtifactId,
            encodePlainArtifactStoredContent({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'CI' }),
            encodePlainArtifactStoredContent({ body: JSON.stringify(deployment.content) }));
      }
      let origin: string;
      const server = createServer({ key, cert, ca: [focusedCa, selectedCa], requestCert: true, rejectUnauthorized: false }, (request, response) => {
        const [mount, ...suffix] = new URL(request.url ?? '/', origin).pathname.split('/').slice(1);
        const path = `/${suffix.join('/')}`;
        const socket = request.socket as TLSSocket;
        const peer = socket.authorized ? peers.get(socket.getPeerCertificate().fingerprint256) ?? 'unknown' : 'none';
        const account = tokens.get(request.headers.authorization ?? '');
        attempts.push({ mount, path, peer, account });
        response.setHeader('content-type', 'application/json');
        if (path.startsWith('/v1/features')) {
          response.end(JSON.stringify({ features: {}, capabilities: { serverIdentity: { serverIdentityId: `srv_${mount}` } },
            homeConnectionDescriptor: descriptor(mount) }));
        } else if (path === '/v2/account/settings') {
          response.end(JSON.stringify({ version: 1, content: { t: 'plain', v: {} } }));
        } else if (path === '/v1/account/encryption') {
          response.end(JSON.stringify({ mode: 'plain', updatedAt: 0 }));
        } else if (path === deploymentArtifactPath) {
          void artifactHome.inject({ method: 'GET', url: path }).then(result => {
            response.statusCode = result.statusCode;
            response.end(result.body);
          }, () => { response.statusCode = 500; response.end(); });
        } else if (path === machinePath) {
          response.end(JSON.stringify({ machine: { id: 'holder', kind: 'persistent', active: true,
            revokedAt: null, replacedByMachineId: null,
            operationProtocolCapabilities: { irohMachineEndpoint: { protocolVersions: [1], endpointId: 'b'.repeat(64) } },
            operationProtocolCapabilitiesRevision: 1 } }));
        } else if (path === grantPath) {
          request.resume();
          response.statusCode = 403;
          response.end(JSON.stringify({ error: 'action_forbidden' }));
        } else if (path === workspaceListPath) {
          request.resume();
          response.end(JSON.stringify({ status: 'listed', coverage: 'complete', rows: workspaces }));
        } else if (path === pluginIntentPath) {
          request.resume();
          response.statusCode = 409;
          response.end(JSON.stringify({ error: 'plugin_account_execution_unavailable' }));
        } else if (path === '/v1/auth/mtls' && peer === 'none') {
          response.statusCode = 403;
          response.end(JSON.stringify({ error: 'mtls-required' }));
        } else if (path === '/v1/auth/mtls') {
          response.end(JSON.stringify({ success: true, pending: 'pending-synthetic', intent: 'connect', identity: { displayName: peer } }));
        } else if (path === '/v1/auth/mtls/claim') {
          response.end(JSON.stringify({ success: true, connected: true }));
        } else {
          response.end(JSON.stringify({ peer }));
        }
      });
      const output = captureStdout();
      try {
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Fixture did not bind');
        origin = `https://127.0.0.1:${address.port}`;
        setDefaultCACertificates([...previousCAs, ca]);
        for (const key of ['HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL',
          'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_TOKEN', 'HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE']) {
          vi.stubEnv(key, undefined);
        }
        vi.stubEnv('HAPPIER_HOME_DIR', homeDir);
        vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_MODE', 'auto');
        vi.stubEnv('NO_PROXY', '127.0.0.1');
        reloadConfiguration();
        for (const mount of ['focused', 'selected']) {
          const base = `${origin}/${mount}`;
          const files = certificate.get(mount);
          const profile = await addServerProfile({
            name: mount, serverUrl: base, webappUrl: base, use: mount === 'focused',
            ...(files ? { clientCertificate: { origin, certificatePath: files.leafCertificatePath, keyPath: files.privateKeyPath } } : {}),
          });
          if (mount !== 'selected' || (mode !== 'URL-only selection' && mode !== 'implicit copy destination')) {
            await adoptServerProfileHomeConnectionDescriptor({
              expectedProfileId: profile.id, observation: 'exact', descriptor: descriptor(mount),
            });
          }
          await writeCredentialsTokenOnlyForServerId(profile.id, { token: tokenFor(mount) });
        }
        reloadConfiguration();
        await runWithServerProfileSelection('selected', async () => {
          const selectedTransport = await fetchWithConfiguredHomeTransport(`${origin}/selected/before`);
          await expect(selectedTransport.json()).resolves.toEqual({ peer: 'selected' });
        });
        const focusedTransport = await fetchWithConfiguredHomeTransport(`${origin}/focused/before`);
        await expect(focusedTransport.json()).resolves.toEqual({ peer: 'focused' });
        if (mode === 'selected files removed' || mode === 'focused files removed') {
          await setServerProfileClientCertificate({ serverId: mode === 'selected files removed' ? 'selected' : 'focused', credential: null });
          reloadConfiguration();
        }
        attempts.length = 0;
        if (mode === 'deployment CI step') {
          // The deployment metadata transport represents the fixture Home; encryption mode and stored content use real HTTPS.
          const deploymentAction = async () => ({ ok: true as const, environment: deployment.environment, targetLinks: [] });
          const executor = createActionExecutor({
            ...createUnavailableActionTransportDeps(),
            deploymentAction,
            resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(deploymentAction),
            readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1,
              approvalWaivedSurfaces: { 'deployments.environments.get': ['cli'] } }),
          });
          const consoleOutput = vi.spyOn(console, 'log').mockImplementation(() => {});
          await handleActionsCommand(['get', 'deployments.deploy', '--github-actions', '--environment', deployment.environment.id,
            '--server-id', 'selected', '--json'], {
            createExecutorFn: () => ({ ...executor, resolveSessionTarget: async (): Promise<never> => { throw new Error('No Session'); } }),
          });
          const reads = attempts.filter(({ path }) => path === '/v1/account/encryption' || path === deploymentArtifactPath);
          expect(consoleOutput).toHaveBeenCalledWith(expect.stringContaining('${{ github.sha }}'));
          expect(reads.map(({ path }) => path)).toEqual(expect.arrayContaining(['/v1/account/encryption', deploymentArtifactPath]));
          expect(reads).toEqual(reads.map(({ path }) => ({ mount: 'selected', path, peer: 'selected', account: 'selected' })));
          return;
        }
        if (mode === 'contributed Action discovery') {
          const action = formatQualifiedPluginActionId({ pluginId: 'example.tool', localId: 'run' });
          await handleActionsCommand(['invoke', action, '--input-json', '{}', '--server-id', 'selected', '--json']);
          expect(attempts.filter(({ path }) => path === '/v2/account/settings' || path === pluginIntentPath)).toEqual([
            { mount: 'selected', path: '/v2/account/settings', peer: 'selected', account: 'selected' },
            { mount: 'selected', path: pluginIntentPath, peer: 'selected', account: 'selected' },
          ]);
          expect(JSON.parse(output.text())).toMatchObject({ ok: false });
          return;
        }
        if (mode === 'filesystem upload') {
          // Native Iroh is an OS boundary. The authenticated Home refuses the grant before opening a peer tunnel.
          nativeBoundary.load.mockReturnValue({ available: true, native: {
            createEndpoint: async () => ({ endpointHandle: 'local-endpoint', endpointId: 'a'.repeat(64) }),
            getEndpointStatus: async () => ({ active: true, endpointId: 'a'.repeat(64), relayUrls: [], directAddresses: [] }),
            shutdownEndpoint: async () => {},
          } });
          const sourcePath = join(homeDir, 'source.txt');
          await writeFile(sourcePath, 'local fixture');
          await handleActionsCommand(['invoke', 'daemon.filesystem.upload', '--machine-id', 'holder', '--server-id', 'selected',
            '--source-path', sourcePath, '--input-json', JSON.stringify({
              rootPath: '/repo', path: 'copy.txt', overwrite: false, source: { sourceId: 'local-source', sizeBytes: 13 },
            }), '--json']);
          const authenticated = attempts.filter(({ path }) => path === '/v1/features/authenticated' || path === machinePath || path === grantPath);
          expect(authenticated.map(({ path }) => path)).toEqual([
            '/v1/features/authenticated', machinePath, grantPath,
          ]);
          expect(authenticated).toEqual(authenticated.map(({ path }) => ({ mount: 'selected', path, peer: 'selected', account: 'selected' })));
          expect(JSON.parse(output.text())).toMatchObject({ ok: false, error: {
            code: expect.not.stringMatching(/invalid_arguments|not_authenticated/),
          } });
          return;
        }
        if (mode === 'compiled local checkout') {
          const argv = ['project', 'script', 'run', 'test', '--server-id', 'selected', '--json'];
          const command = findCompiledActionCliCommand(argv);
          if (!command) throw new Error('Missing compiled project script command');
          const execute = vi.fn(async (_id: string, _input: unknown) => ({ ok: true as const, result: { ok: true } }));
          const invoke = () => runCompiledActionCliCommand({ command, argv,
            deps: { getCwdFn: () => '/repo/src', hasSessionMcpContextFn: () => false,
              createExecutorFn: () => ({ execute, resolveSessionTarget: async (): Promise<never> => { throw new Error('No Session'); } }), },
          });
          await updateMachineRegistration(() => ({ machineId: 'machine-focused', accountId: 'focused' }), 'focused');
          await invoke();
          expect.soft(JSON.parse(output.text())).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
          expect.soft(attempts.some(({ path }) => path === workspaceListPath)).toBe(false);
          output.chunks.length = 0;
          attempts.length = 0;
          process.exitCode = undefined;
          execute.mockClear();
          await updateMachineRegistration(() => ({ machineId: 'machine-selected', accountId: 'selected' }), 'selected');
          await invoke();
          expect(execute.mock.calls[0]?.[1]).toMatchObject({ workspace: {
            serverId: 'srv_selected', workspaceId: 'checkout-selected', machineId: 'machine-selected', rootPath: '/repo',
          } });
          const reads = attempts.filter(({ path }) => path === '/v1/account/encryption' || path === workspaceListPath);
          expect(reads.some(({ path }) => path === workspaceListPath)).toBe(true);
          expect(reads).toEqual(reads.map(({ path }) => ({ mount: 'selected', path, peer: 'selected', account: 'selected' })));
          return;
        }
        if (mode === 'implicit copy destination') {
          const endpoint = { serverId: 'selected', machineId: 'holder', rootPath: '/repo' };
          await handleActionsCommand(['invoke', 'daemon.filesystem.copy', '--json', '--input-json', JSON.stringify({
            kind: 'target_copy', source: { ...endpoint, path: 'input.txt' }, destination: { ...endpoint, path: 'output.txt' },
            overwrite: false, recursive: false,
          })]);
          expect.soft(JSON.parse(output.text())).toMatchObject({ ok: false, error: { code: 'target_unavailable' } });
          expect(attempts.filter(({ mount }) => mount === 'selected')).toEqual([]);
          return;
        }
        terminal.interactive = mode === 'interactive';
        const confirmed: string[] = [];
        terminal.confirm.mockImplementation(async question => {
          confirmed.push(question);
          return true;
        });

        await handleActionsCommand(['invoke', 'account.identity.connect', '--server-id', 'selected',
          '--input-json', '{"provider":"mtls","intent":"connect"}',
          ...(terminal.interactive ? [] : ['--yes']), '--json']);
        const hasSelectedFiles = mode !== 'selected files removed';
        const expectedPeer = hasSelectedFiles ? 'selected' : 'none';
        const expectedChallenge = { mount: 'selected', path: '/v1/auth/mtls', peer: expectedPeer, account: 'selected' };
        expect(attempts.filter(({ path }) => path === '/v1/auth/mtls' || path === '/v1/auth/mtls/claim')).toEqual(
          hasSelectedFiles ? [expectedChallenge, { ...expectedChallenge, path: '/v1/auth/mtls/claim' }] : [expectedChallenge],
        );
        expect(JSON.parse(output.text())).toMatchObject(hasSelectedFiles ? { ok: true } : {
          ok: false, error: { code: 'certificate_required' },
        });
        if (mode === 'URL-only selection') expect(attempts[0]).toEqual({
          mount: 'selected', path: '/v1/features/authenticated', peer: 'selected', account: 'selected',
        });
        expect(attempts.map(({ mount, peer }) => ({ mount, peer }))).toEqual(
          attempts.map(() => ({ mount: 'selected', peer: expectedPeer })),
        );
        if (mode === 'interactive') expect(confirmed).toEqual([expect.stringContaining('selected')]);
        else expect(confirmed).toEqual([]);

        expect(configuration.activeServerId).toBe('focused');
        const next = await fetchWithConfiguredHomeTransport(`${origin}/focused/next`);
        await expect(next.json()).resolves.toEqual({ peer: mode === 'focused files removed' ? 'none' : 'focused' });
      } finally {
        output.restore();
        setDefaultCACertificates(previousCAs);
        server.closeAllConnections();
        await new Promise<void>(resolve => server.close(() => resolve()));
        await Promise.all([artifactHome.close(), ...[gateway, focused, selected].map(fixture => fixture.cleanup())]);
      }
    });
  },
);
