import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { createServer, type RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AGENT_EXTERNAL_SESSION_HOOK_LIMITS } from '@happier-dev/plugin-sdk/sessions/external';
import { AccountSettingsSchema, FeaturesResponseSchema } from '@happier-dev/protocol';
import { afterAll, expect, it, vi } from 'vitest';

import { createRpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { configuration, reloadConfiguration } from '@/configuration';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveBuiltInContributions } from '@/plugins/projection/registry/resolveBuiltInContributions';
import { createQualifiedExternalSessionHookDaemonIngress } from '@/plugins/runtime/hooks/session/qualifiedExternalSessionHookDaemonIngress';
import { startQualifiedExternalSessionHookListener } from '@/plugins/runtime/hooks/session/qualifiedExternalSessionHookTransport';
import { QUALIFIED_EXTERNAL_SESSION_HOOK_PATH } from '@/plugins/runtime/hooks/session/server';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { applyExternalSessionHookInstallationAction } from '@/session/actions/externalSessions/hookInstallationConfiguration';
import {
  resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createDeferred } from '@/testkit/async/deferred';

import { registerMachineExternalSessionsRpcHandlers } from './rpcHandlers.externalSessions';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open) };
});

vi.mock('node:http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:http')>();
  return { ...actual, createServer: vi.fn((handler: RequestListener) => actual.createServer(handler)) };
});

afterAll(async () => await pluginReloadController.shutdown());

it.each([
  { startup: 'restored', expectedStatus: 200 },
  { startup: 'failed', expectedStatus: 403 },
  { startup: 'disposed', expectedStatus: 403 },
  { startup: 'listener-recovered', expectedStatus: 403 },
] as const)('settles retained Codex hook operations when bootstrap is $startup', async ({ startup, expectedStatus }) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-hook-bootstrap-'));
  vi.stubEnv('HAPPIER_HOME_DIR', root);
  vi.stubEnv('CODEX_HOME', root);
  reloadConfiguration();
  const activeServerDir = configuration.activeServerDir;
  const machineId = 'bootstrap-machine';
  const agentId = 'codex';
  const agent = { pluginId: 'happier.agent.codex', localId: agentId };
  const scopeKey = 'bootstrap-account';
  const installationIdentity = 'retained-installation';
  const hostInstallationId = 'retained-custody';
  const ingressPrincipalRef = randomUUID();
  const releaseCredential = createDeferred();
  const readStarted = createDeferred();
  const actualOpen = vi.mocked(open).getMockImplementation()!;
  const actualCreateServer = vi.mocked(createServer).getMockImplementation()!;
  let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
  let warm: Awaited<ReturnType<typeof startQualifiedExternalSessionHookListener>> | undefined;
  let registration: ReturnType<typeof registerMachineExternalSessionsRpcHandlers> | undefined;
  let disposing: Promise<void> | undefined;
  try {
    setActiveAccountSettingsSnapshot({
      source: 'network',
      scopeKey,
      settings: AccountSettingsSchema.parse({}),
      settingsSecretsReadKeys: [],
      settingsVersion: 1,
      loadedAtMs: Date.now(),
    });
    const pluginIds = [agent.pluginId];
    runtime = await createAdmittedPluginRuntimeFixture({
      happyHomeDir: root,
      controller: pluginReloadController,
      runtimeOptions: {
        contributes: createResolvedContributionRegistry(resolveBuiltInContributions({ pluginIds })),
        pluginIds,
        scopedActionRuntime: {
          credentials: { token: 'fixture-account', encryption: null },
          actionsSettingsProvider: createActionSettingsProvider({ scopeKey }),
        },
      },
    });
    await runtime.registry.activateContributionsOnDemand([{ ...agent, family: 'agents' }]);
    const activeAgent = runtime.registry.agentRuntimesByAgentId.get(agentId);
    const variant = activeAgent?.externalSessionHooks?.installationVariants[0];
    const stop = variant?.events.find((event) => event.nativeEventName === 'Stop');
    if (!activeAgent?.retirementSignal || !variant || !stop) throw new Error('Expected the contributed Codex Stop');

    const warmIngress = createQualifiedExternalSessionHookDaemonIngress({
      machineId,
      isFeatureEnabled: () => true,
      projection: {
        resolveQualifiedCurrentLink: () => null,
        admitQualifiedFacts: async () => false,
        admitQualifiedFactsForCurrentLink: async () => false,
      },
    });
    const warmListener = await startQualifiedExternalSessionHookListener({ activeServerDir, ingress: warmIngress });
    warm = warmListener;
    const credentials = await Promise.all(variant.events.map(async (event) => {
      const credential = await warmListener.createOrReuseCredential({
        machineId, agentId, qualifiedContributionId: agent, installationIdentity, hostInstallationId,
        installationPrincipalRef: ingressPrincipalRef,
        eventId: event.eventId, variantId: variant.variantId,
        pluginOccurrenceId: activeAgent.occurrenceId, retirementSignal: activeAgent.retirementSignal!,
      });
      return [event.eventId, credential] as const;
    }));
    const credentialsByEvent = new Map(credentials);
    const custody = {
      activeServerDir, machineId, qualifiedAgent: agent, installationIdentity, hostInstallationId, ingressPrincipalRef,
      executableIdentity: 'fixture-executable',
    };
    const configFile = join(root, 'hooks.json');
    await expect(applyExternalSessionHookInstallationAction({
      ...custody,
      action: 'install',
      selectedVariant: variant,
      targets: variant.targets.map((target) => ({ targetId: target.targetId, absolutePath: configFile })),
      materializeOwnedEntry: ({ event }) => warmListener.buildOwnedEntry({ event, credential: credentialsByEvent.get(event.eventId)! }),
    })).resolves.toMatchObject({ ok: true, state: 'installed_disabled' });
    await expect(applyExternalSessionHookInstallationAction({ ...custody, action: 'enable' }))
      .resolves.toMatchObject({ ok: true, state: 'installed_enabled' });
    const stopCredential = credentialsByEvent.get(stop.eventId)!;
    const token = (await readFile(stopCredential.secretFile, 'utf8')).trim();
    warmListener.enable(stopCredential.eventPrincipalRef);
    const port = warmListener.port;
    const nativeSessionId = randomUUID();
    const turnId = randomUUID();
    const sendStop = async (secret: string) => {
      const now = Date.now();
      const response = await fetch(`http://127.0.0.1:${port}${QUALIFIED_EXTERNAL_SESSION_HOOK_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-happier-hook-secret': secret, Connection: 'close' },
        signal: AbortSignal.timeout(AGENT_EXTERNAL_SESSION_HOOK_LIMITS.totalHookDeadlineMs),
        body: JSON.stringify({
          eventId: stop.eventId,
          observedAtMs: now,
          forwardingStartedAtMs: now,
          nativePayload: {
            hook_event_name: 'Stop',
            session_id: nativeSessionId,
            turn_id: turnId,
            stop_hook_active: false,
            transcript_path: join(root, 'rollout.jsonl'),
            last_assistant_message: 'Fixture reply',
          },
        }),
      });
      await response.text();
      return response.status;
    };
    expect(await sendStop(token)).toBe(200);
    await warmListener.stop();
    warm = undefined;

    vi.mocked(open).mockImplementation(async (...args) => {
      if (args[0] === stopCredential.secretFile && args[1] === 'r') {
        readStarted.resolve();
        await releaseCredential.promise;
        if (startup === 'failed') {
          throw Object.assign(new Error('Fixture credential file cannot be read'), { code: 'EIO' });
        }
      }
      return await actualOpen(...args);
    });
    const bindAttemptsBeforeBoot = vi.mocked(createServer).mock.calls.length;
    if (startup === 'listener-recovered') {
      vi.mocked(createServer).mockImplementationOnce(() => {
        throw Object.assign(new Error('Fixture listener bind failed'), { code: 'EACCES' });
      });
    } else vi.mocked(createServer).mockImplementation((...args) => {
      const server = actualCreateServer(...args);
      // Hold the real credential read until this request's body has reached the listener.
      server.prependOnceListener('request', (request) => {
        request.once('end', () => {
          setImmediate(() => {
            if (startup === 'disposed') {
              disposing = registration?.dispose();
              void disposing?.catch(() => undefined);
            } else {
              releaseCredential.resolve();
            }
          });
        });
      });
      return server;
    });
    const features = FeaturesResponseSchema.parse({
      features: { sessions: { enabled: true, direct: { enabled: true } } }, capabilities: {},
    });
    const snapshot = { status: 'ready' as const, features };
    registration = registerMachineExternalSessionsRpcHandlers({
      rpcHandlerManager: createRpcHandlerManager({
        scopePrefix: machineId, encryptionKey: new Uint8Array(32), encryptionVariant: 'dataKey',
        encryptionMode: 'plain', logger: () => {},
      }),
      machineId,
      getServerFeaturesSnapshot: () => snapshot,
    });
    if (startup === 'listener-recovered') {
      const execute = registration.pluginAdmissionOwner?.hookManagementAction;
      if (!execute) throw new Error('Expected the hook management owner');
      const target = { machineId, agent, installationId: hostInstallationId };
      await expect(execute('plugins.sessionHooks.status.get', { machineId, agent, intent: 'passive_inventory' }))
        .resolves.toMatchObject({ ok: true, result: { ok: true, rows: [{ agent }] } });
      await expect(execute('plugins.sessionHooks.uninstall', target))
        .resolves.toMatchObject({ ok: true, result: { ok: true, status: { state: 'not_installed' } } });
      expect(vi.mocked(createServer).mock.calls.length - bindAttemptsBeforeBoot).toBe(1);

      const check = () => execute('plugins.sessionHooks.status.get', { machineId, agent, intent: 'install_preview' });
      await Promise.all([check(), check()]);
      expect(vi.mocked(createServer).mock.calls.length - bindAttemptsBeforeBoot).toBe(2);
      const response = await fetch(`http://127.0.0.1:${port}/`, { headers: { Connection: 'close' } });
      await response.text();
      expect(response.status).toBe(404);
      return;
    }
    await readStarted.promise;
    if (startup === 'restored') {
      const challenge = randomBytes(32).toString('base64url');
      const proof = await fetch(`http://127.0.0.1:${port}${QUALIFIED_EXTERNAL_SESSION_HOOK_PATH}/proof`, {
        headers: { 'x-happier-hook-challenge': challenge, Connection: 'close' },
      });
      expect((await proof.text()).split('\n'))
        .toContain(createHmac('sha256', token).update(`happier-hook-listener:${port}:${challenge}`).digest('base64url'));
    }
    expect(await sendStop(token)).toBe(expectedStatus);
    if (startup === 'restored') {
      expect(await sendStop(randomBytes(32).toString('base64url'))).toBe(403);
    }
  } finally {
    releaseCredential.resolve();
    await (disposing ?? registration?.dispose());
    await warm?.stop();
    await runtime?.dispose();
    vi.mocked(open).mockImplementation(actualOpen);
    vi.mocked(createServer).mockImplementation(actualCreateServer);
    resetActiveAccountSettingsSnapshotForTests();
    vi.unstubAllEnvs();
    reloadConfiguration();
    await rm(root, { force: true, recursive: true });
  }
}, 15_000);
