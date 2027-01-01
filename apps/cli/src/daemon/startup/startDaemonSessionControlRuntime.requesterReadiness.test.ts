import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import { PLUGIN_MANIFEST as DROID_PLUGIN_MANIFEST } from '@happier-dev/plugins-droid/manifest';

import { resetAccountProfileHttpCacheForTests } from '@/api/accountProfile';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectManifestAgentContribution } from '@/plugins/projection/registry/projectManifestAgentContribution';
import { createAgentSessionRunnerFactoryBinding } from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { configuration } from '@/configuration';
import { createAgentRuntimeDaemonServiceAuthorityPath, publishAgentRuntimeDaemonServiceAuthority } from '../agentRuntime/sessionBridgeAuthorization';
import { createConnectedAccountPurposeBindingOwner } from '../connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { ConnectedServiceRuntimeRegistry } from '../connectedServices/runtimeRegistry/registry';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from '../connectedServices/connectedServiceChildEnvironment';
import {
  createRequesterSessionRuntimeContextResolver,
  type RequesterSessionRuntimeContext,
} from '../sessionEncryption/requesterSessionCredentials';
import type { ScopedSessionRequester } from '../spawn/scopedSessionLaunch';
import { legacyPidSessionTrackingKey, type TrackedSessionMap } from '../sessions/sessionTrackingKey';
import { createRequesterSessionControlRuntimeFixture } from '../testkit/requesterSessionControlRuntimeFixture';
import type { TrackedSession } from '../types';

it('returns session control before retained Session recovery needs the requester factory', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-startup-requester-readiness-'));
  const trackingKey = legacyPidSessionTrackingKey(7811);
  const trackedSessions: TrackedSessionMap = new Map([[trackingKey, {
    trackingKey, pid: 7811, startedBy: 'daemon', happySessionId: 'retained-session', reattachedFromDiskMarker: true,
    spawnOptions: {
      directory,
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      connectedServiceMaterializationIdentityV1: { v: 1, id: 'csm_retained', createdAt: 1 },
      connectedServices: { v: 2, bindingsByServiceId: {
        'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'primary' },
      } },
      environmentVariables: { [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([
        { kind: 'profile', serviceId: 'openai-codex', profileId: 'primary', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa' },
      ]) },
    },
  }]]);
  let ready!: () => void;
  const readiness = new Promise<void>(resolve => { ready = resolve; });
  let waiting!: () => void;
  const readinessRequested = new Promise<void>(resolve => { waiting = resolve; });
  let factoryReady = false;
  const factory = async () => null;
  const resolver = createRequesterSessionRuntimeContextResolver({
    trackedSessions,
    getCreateRuntime: () => factoryReady ? factory : null,
    whenRuntimeCreatable: () => { waiting(); return readiness; },
    // No recovered custody exists in this fixture; no credential files are opened.
    recoverBootstrap: async () => null,
  });
  const starting = createRequesterSessionControlRuntimeFixture({
    happyHomeDir: join(directory, 'home'), activeServerDir: join(directory, 'home', 'servers', 'home'),
    serverId: 'home', serverHttpBaseUrl: 'https://home.invalid', machineId: 'machine', custodianAccountId: 'owner',
    credentials: { token: 'fixture', encryption: null }, connectedServicesMaterializationBaseDir: join(directory, 'materialized'),
    registry: new ConnectedServiceRuntimeRegistry(), trackedSessions, getRequester: () => null,
    resolveRequesterSessionRuntimeContext: resolver, resolveQualifiedConnectedAccountV4Support: () => 'advertised',
  });
  try {
    expect(await Promise.race([
      starting.then(() => 'started'),
      readinessRequested.then(() => 'requester-wait-before-startup-returned'),
    ])).toBe('started');
    factoryReady = true;
    ready();
    const fixture = await starting;
    // Mirrors startDaemon: install factory, then recover retained targets.
    await fixture.runtime.initializeReattachedSessions();
  } finally {
    factoryReady = true;
    ready();
    const fixture = await starting;
    await fixture.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

const abortableDelay = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

async function startProfileLoopbackServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<Readonly<{ baseUrl: string; close: () => Promise<void> }>> {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function buildConnectedProfileJson(accountId: string, profileId: string): string {
  return JSON.stringify({
    id: accountId,
    connectedServicesV2: [
      {
        serviceId: 'openai-codex',
        profiles: [{ profileId, status: 'connected' }],
        groups: [],
      },
    ],
    connectedServiceCredentialRevisionsV1: [
      {
        serviceId: 'openai-codex',
        profileId,
        credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
      },
    ],
  });
}

function createMinimalRequesterContext(input: Readonly<{
  sessionId: string;
  accountId: string;
  serverId: string;
  machineId: string;
  serverHttpBaseUrl: string;
  token: string;
  isCurrent?: (signal?: AbortSignal) => Promise<boolean>;
}>): RequesterSessionRuntimeContext {
  return {
    bootstrap: {
      attribution: {
        accountId: input.accountId,
        serverId: input.serverId,
        machineId: input.machineId,
        installationId: 'installation',
      },
      credentials: { token: input.token, encryption: null },
      serverHttpBaseUrl: input.serverHttpBaseUrl,
      getBoundSessionId: () => input.sessionId,
    },
    isCurrent: input.isCurrent ?? (async (signal?: AbortSignal) => {
      signal?.throwIfAborted();
      return true;
    }),
    dispose: async () => {},
  } as unknown as RequesterSessionRuntimeContext;
}

function createReattachedSessionFixture(input: Readonly<{
  pid: number;
  sessionId: string;
  directory: string;
  profileId: string;
  materializationId: string;
  includeSelectionsEnv?: boolean;
  withRunnerIdentity?: boolean;
  attribution?: Readonly<{ accountId: string; serverId: string; machineId: string; installationId: string }>;
  scopedSessionRequester?: ScopedSessionRequester;
}>): TrackedSession {
  const trackingKey = legacyPidSessionTrackingKey(input.pid);
  return {
    trackingKey,
    pid: input.pid,
    startedBy: 'daemon',
    happySessionId: input.sessionId,
    reattachedFromDiskMarker: true,
    ...(input.attribution ? { requesterWorkAttributionV1: input.attribution } : {}),
    ...(input.scopedSessionRequester ? { scopedSessionRequester: input.scopedSessionRequester } : {}),
    ...(input.withRunnerIdentity
      ? {
          processStartTimeMs: 1_700_000_000_000 + input.pid,
          processCommandHash: 'a'.repeat(64),
          agentRuntimeDaemonServiceAuthorityFilePath: join(
            input.directory,
            `authority-${input.sessionId}.json`,
          ),
        }
      : {}),
    spawnOptions: {
      directory: input.directory,
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      connectedServiceMaterializationIdentityV1: { v: 1, id: input.materializationId, createdAt: 1 },
      connectedServices: {
        v: 2,
        bindingsByServiceId: {
          'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: input.profileId },
        },
      },
      ...(input.includeSelectionsEnv === false
        ? {}
        : {
            environmentVariables: {
              [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([
                {
                  kind: 'profile',
                  serviceId: 'openai-codex',
                  profileId: input.profileId,
                  credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
                },
              ]),
            },
          }),
    },
  };
}

describe('reattached session startup parallel recovery cost contract', () => {
  afterEach(() => {
    resetAccountProfileHttpCacheForTests();
  });

  it('overlaps borrowed-account projection reads with matched 1:1 HTTP counts, reverse-completion order determinism, and zero cross-session auth leakage', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-reattach-borrowed-parallel-'));
    const serverId = 'home';
    const machineId = 'machine-reattach';
    const sessionSpecs = [
      { pid: 8101, sessionId: 'session-1', accountId: 'acct-alpha', token: 'tok-alpha', profileId: 'profile-alpha', delayMs: 110 },
      { pid: 8102, sessionId: 'session-2', accountId: 'acct-beta', token: 'tok-beta', profileId: 'profile-beta', delayMs: 70 },
      { pid: 8103, sessionId: 'session-3', accountId: 'acct-gamma', token: 'tok-gamma', profileId: 'profile-gamma', delayMs: 30 },
    ] as const;
    const specByToken = new Map<string, (typeof sessionSpecs)[number]>(sessionSpecs.map((spec) => [spec.token, spec]));

    let httpInFlight = 0;
    let peakHttpInFlight = 0;
    const profileReadsByToken = new Map<string, number>();
    const completionOrder: string[] = [];

    const server = await startProfileLoopbackServer((req, res) => {
      if (req.method !== 'GET' || req.url !== '/v1/account/profile') {
        res.statusCode = 404;
        res.end();
        return;
      }
      const authHeader = req.headers.authorization ?? '';
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length) : '';
      profileReadsByToken.set(token, (profileReadsByToken.get(token) ?? 0) + 1);
      const spec = specByToken.get(token);
      if (!spec) {
        res.statusCode = 401;
        res.end();
        return;
      }
      httpInFlight += 1;
      peakHttpInFlight = Math.max(peakHttpInFlight, httpInFlight);
      const timer = setTimeout(() => {
        httpInFlight -= 1;
        completionOrder.push(token);
        res.setHeader('Content-Type', 'application/json');
        res.end(buildConnectedProfileJson(spec.accountId, spec.profileId));
      }, spec.delayMs);
      res.once('close', () => {
        if (!res.writableEnded) {
          clearTimeout(timer);
          httpInFlight -= 1;
        }
      });
    });

    const trackedSessions: TrackedSessionMap = new Map(
      sessionSpecs.map((spec) => {
        const tracked = createReattachedSessionFixture({
          pid: spec.pid,
          sessionId: spec.sessionId,
          directory,
          profileId: spec.profileId,
          materializationId: `csm_${spec.sessionId}`,
          attribution: { accountId: spec.accountId, serverId, machineId, installationId: 'installation' },
        });
        return [tracked.trackingKey, tracked] as const;
      }),
    );
    const contextBySessionId = new Map<string, RequesterSessionRuntimeContext>(
      sessionSpecs.map((spec) => [
        spec.sessionId,
        createMinimalRequesterContext({
          sessionId: spec.sessionId,
          accountId: spec.accountId,
          serverId,
          machineId,
          serverHttpBaseUrl: server.baseUrl,
          token: spec.token,
        }),
      ]),
    );
    const registry = new ConnectedServiceRuntimeRegistry();
    const fixture = await createRequesterSessionControlRuntimeFixture({
      happyHomeDir: join(directory, 'home'),
      activeServerDir: join(directory, 'home', 'servers', serverId),
      serverId,
      serverHttpBaseUrl: server.baseUrl,
      machineId,
      custodianAccountId: 'custodian-owner',
      credentials: { token: 'tok-custodian', encryption: null },
      connectedServicesMaterializationBaseDir: join(directory, 'materialized'),
      registry,
      trackedSessions,
      getRequester: () => null,
      resolveRequesterSessionRuntimeContext: async (sessionId, _attribution, signal) => {
        signal?.throwIfAborted();
        return contextBySessionId.get(sessionId) ?? null;
      },
      resolveQualifiedConnectedAccountV4Support: () => 'advertised',
    });

    try {
      await fixture.runtime.initializeReattachedSessions();
      expect(peakHttpInFlight).toBe(3);
      expect(httpInFlight).toBe(0);
      expect(completionOrder).toEqual(['tok-gamma', 'tok-beta', 'tok-alpha']);
      expect(profileReadsByToken.get('tok-alpha')).toBe(1);
      expect(profileReadsByToken.get('tok-beta')).toBe(1);
      expect(profileReadsByToken.get('tok-gamma')).toBe(1);
      expect(profileReadsByToken.get('tok-custodian') ?? 0).toBe(0);
      expect(registry.listTargets().map((target) => target.sessionId)).toEqual([
        'session-1',
        'session-2',
        'session-3',
      ]);
    } finally {
      await fixture.dispose();
      await server.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("leaves another person's restarted Session out of the Machine owner's account updates, even under the same account name", async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-reattach-scoped-'));
    const server = await startProfileLoopbackServer((_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(buildConnectedProfileJson('custodian-owner', 'primary'));
    });
    const own = createReattachedSessionFixture({ pid: 8251, sessionId: 'owner-session', directory, profileId: 'primary', materializationId: 'csm_owner' });
    const guest = createReattachedSessionFixture({ pid: 8252, sessionId: 'guest-session', directory, profileId: 'primary', materializationId: 'csm_guest',
      scopedSessionRequester: { homeServerIdentityId: 'home-identity', attribution: { accountId: 'guest', serverId: 'home-identity', machineId: 'machine', installationId: 'installation' } } });
    const registry = new ConnectedServiceRuntimeRegistry();
    const fixture = await createRequesterSessionControlRuntimeFixture({
      happyHomeDir: join(directory, 'home'), activeServerDir: join(directory, 'home', 'servers', 'home'),
      serverId: 'home', serverHttpBaseUrl: server.baseUrl, machineId: 'machine', custodianAccountId: 'custodian-owner',
      credentials: { token: 'tok-custodian', encryption: null }, connectedServicesMaterializationBaseDir: join(directory, 'materialized'),
      registry, trackedSessions: new Map([own, guest].map((tracked) => [tracked.trackingKey, tracked])), getRequester: () => null,
      resolveRequesterSessionRuntimeContext: async () => null, resolveQualifiedConnectedAccountV4Support: () => 'advertised',
    });
    try {
      await fixture.runtime.initializeReattachedSessions();
      expect(registry.listTargets().map((target) => target.sessionId)).toEqual(['owner-session']);
    } finally {
      await fixture.dispose();
      await server.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('shares one in-flight ownedProjectionPromise across concurrent custodian sessions while preserving declaration order', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-reattach-owned-shared-'));
    const serverId = 'home';
    const machineId = 'machine-owned';
    const sessionSpecs = [
      { pid: 8201, sessionId: 'owned-1', delayMs: 70 },
      { pid: 8202, sessionId: 'owned-2', delayMs: 45 },
      { pid: 8203, sessionId: 'owned-3', delayMs: 20 },
    ] as const;
    const delayBySessionId = new Map<string, number>(sessionSpecs.map((spec) => [spec.sessionId, spec.delayMs]));

    let custodianProfileReads = 0;
    const server = await startProfileLoopbackServer((req, res) => {
      if (req.method !== 'GET' || req.url !== '/v1/account/profile') {
        res.statusCode = 404;
        res.end();
        return;
      }
      if (req.headers.authorization !== 'Bearer tok-custodian') {
        res.statusCode = 401;
        res.end();
        return;
      }
      custodianProfileReads += 1;
      const timer = setTimeout(() => {
        res.setHeader('Content-Type', 'application/json');
        res.end(buildConnectedProfileJson('custodian-owner', 'primary'));
      }, 90);
      res.once('close', () => {
        if (!res.writableEnded) clearTimeout(timer);
      });
    });

    const trackedSessions: TrackedSessionMap = new Map(
      sessionSpecs.map((spec) => {
        const tracked = createReattachedSessionFixture({
          pid: spec.pid,
          sessionId: spec.sessionId,
          directory,
          profileId: 'primary',
          materializationId: `csm_${spec.sessionId}`,
        });
        return [tracked.trackingKey, tracked] as const;
      }),
    );

    let resolveInFlight = 0;
    let peakResolveInFlight = 0;
    const firstResolveSeen = new Set<string>();
    const registry = new ConnectedServiceRuntimeRegistry();
    const fixture = await createRequesterSessionControlRuntimeFixture({
      happyHomeDir: join(directory, 'home'),
      activeServerDir: join(directory, 'home', 'servers', serverId),
      serverId,
      serverHttpBaseUrl: server.baseUrl,
      machineId,
      custodianAccountId: 'custodian-owner',
      credentials: { token: 'tok-custodian', encryption: null },
      connectedServicesMaterializationBaseDir: join(directory, 'materialized'),
      registry,
      trackedSessions,
      getRequester: () => null,
      resolveRequesterSessionRuntimeContext: async (sessionId, _attribution, signal) => {
        signal?.throwIfAborted();
        if (!firstResolveSeen.has(sessionId)) {
          firstResolveSeen.add(sessionId);
          resolveInFlight += 1;
          peakResolveInFlight = Math.max(peakResolveInFlight, resolveInFlight);
          try {
            await abortableDelay(delayBySessionId.get(sessionId) ?? 10, signal);
          } finally {
            resolveInFlight -= 1;
          }
        }
        return null;
      },
      resolveQualifiedConnectedAccountV4Support: () => 'advertised',
    });

    try {
      await fixture.runtime.initializeReattachedSessions();
      expect(peakResolveInFlight).toBe(3);
      expect(resolveInFlight).toBe(0);
      expect(custodianProfileReads).toBe(1);
      expect(registry.listTargets().map((target) => target.sessionId)).toEqual([
        'owned-1',
        'owned-2',
        'owned-3',
      ]);
    } finally {
      await fixture.dispose();
      await server.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('isolates per-session failures in both target registration and reattached request-auth recovery without blocking siblings', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-reattach-partial-failure-'));
    const serverId = 'home';
    const machineId = 'machine-partial';
    const specs = [
      { pid: 8301, sessionId: 'ok-1', accountId: 'acct-ok-1', token: 'tok-ok-1', profileId: 'prof-1', httpStatus: 200, delayMs: 80, failResolve: false },
      { pid: 8302, sessionId: 'fail-resolve', accountId: 'acct-fail-r', token: 'tok-fail-r', profileId: 'prof-r', httpStatus: 200, delayMs: 20, failResolve: true },
      { pid: 8303, sessionId: 'fail-http', accountId: 'acct-fail-h', token: 'tok-fail-h', profileId: 'prof-h', httpStatus: 500, delayMs: 25, failResolve: false },
      { pid: 8304, sessionId: 'ok-3', accountId: 'acct-ok-3', token: 'tok-ok-3', profileId: 'prof-3', httpStatus: 200, delayMs: 30, failResolve: false },
    ] as const;
    const specByToken = new Map<string, (typeof specs)[number]>(specs.map((spec) => [spec.token, spec]));
    const specBySessionId = new Map<string, (typeof specs)[number]>(specs.map((spec) => [spec.sessionId, spec]));

    let httpInFlight = 0;
    let peakHttpInFlight = 0;
    const server = await startProfileLoopbackServer((req, res) => {
      if (req.method !== 'GET' || req.url !== '/v1/account/profile') {
        res.statusCode = 404;
        res.end();
        return;
      }
      const authHeader = req.headers.authorization ?? '';
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length) : '';
      const spec = specByToken.get(token);
      if (!spec) {
        res.statusCode = 401;
        res.end();
        return;
      }
      httpInFlight += 1;
      peakHttpInFlight = Math.max(peakHttpInFlight, httpInFlight);
      const timer = setTimeout(() => {
        httpInFlight -= 1;
        res.statusCode = spec.httpStatus;
        res.setHeader('Content-Type', 'application/json');
        res.end(spec.httpStatus === 200 ? buildConnectedProfileJson(spec.accountId, spec.profileId) : '{}');
      }, spec.delayMs);
      res.once('close', () => {
        if (!res.writableEnded) {
          clearTimeout(timer);
          httpInFlight -= 1;
        }
      });
    });

    const trackedSessions: TrackedSessionMap = new Map(
      specs.map((spec) => {
        const tracked = createReattachedSessionFixture({
          pid: spec.pid,
          sessionId: spec.sessionId,
          directory,
          profileId: spec.profileId,
          materializationId: `csm_${spec.sessionId}`,
          attribution: { accountId: spec.accountId, serverId, machineId, installationId: 'installation' },
        });
        return [tracked.trackingKey, tracked] as const;
      }),
    );
    const contextBySessionId = new Map<string, RequesterSessionRuntimeContext>(
      specs.map((spec) => [
        spec.sessionId,
        createMinimalRequesterContext({
          sessionId: spec.sessionId,
          accountId: spec.accountId,
          serverId,
          machineId,
          serverHttpBaseUrl: server.baseUrl,
          token: spec.token,
        }),
      ]),
    );
    const registry = new ConnectedServiceRuntimeRegistry();
    const fixture = await createRequesterSessionControlRuntimeFixture({
      happyHomeDir: join(directory, 'home'),
      activeServerDir: join(directory, 'home', 'servers', serverId),
      serverId,
      serverHttpBaseUrl: server.baseUrl,
      machineId,
      custodianAccountId: 'custodian-owner',
      credentials: { token: 'tok-custodian', encryption: null },
      connectedServicesMaterializationBaseDir: join(directory, 'materialized'),
      registry,
      trackedSessions,
      getRequester: () => null,
      resolveRequesterSessionRuntimeContext: async (sessionId, _attribution, signal) => {
        signal?.throwIfAborted();
        const spec = specBySessionId.get(sessionId);
        if (spec?.failResolve) {
          throw new Error('requester_session_not_current');
        }
        return contextBySessionId.get(sessionId) ?? null;
      },
      resolveQualifiedConnectedAccountV4Support: () => 'advertised',
    });

    try {
      await fixture.runtime.initializeReattachedSessions();
      expect(peakHttpInFlight).toBe(3);
      expect(registry.listTargets().map((target) => target.sessionId)).toEqual(['ok-1', 'ok-3']);
    } finally {
      await fixture.dispose();
      await server.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('overlaps recoverReattachedAgentRequestAuth across reattached sessions with matched 1:1 resolution and partial-failure isolation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-reattach-auth-parallel-'));
    const serverId = 'home';
    const machineId = 'machine-auth-parallel';
    const specs = [
      { pid: 8401, sessionId: 'auth-1', delayMs: 90, failResolve: false },
      { pid: 8402, sessionId: 'auth-2', delayMs: 55, failResolve: true },
      { pid: 8403, sessionId: 'auth-3', delayMs: 20, failResolve: false },
    ] as const;
    const specBySessionId = new Map<string, (typeof specs)[number]>(specs.map((spec) => [spec.sessionId, spec]));

    const trackedSessions: TrackedSessionMap = new Map(
      specs.map((spec) => {
        const tracked = createReattachedSessionFixture({
          pid: spec.pid,
          sessionId: spec.sessionId,
          directory,
          profileId: 'primary',
          materializationId: `csm_${spec.sessionId}`,
          includeSelectionsEnv: false,
          withRunnerIdentity: true,
        });
        return [tracked.trackingKey, tracked] as const;
      }),
    );

    let authResolveInFlight = 0;
    let peakAuthResolveInFlight = 0;
    const callsBySessionId = new Map<string, number>();
    const completionOrder: string[] = [];
    const pluginRuntimeController = createPluginReloadController({
      happyHomeDir: join(directory, 'home'),
      resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({
        happyHomeDir: join(directory, 'home'),
        contributes: createResolvedContributionRegistry({}),
        pluginIds: [],
      }),
    });
    const startupLease = await pluginRuntimeController.acquireRuntimeRegistry();
    await startupLease.release();

    const fixture = await createRequesterSessionControlRuntimeFixture({
      happyHomeDir: join(directory, 'home'),
      activeServerDir: join(directory, 'home', 'servers', serverId),
      serverId,
      serverHttpBaseUrl: 'http://127.0.0.1:9',
      machineId,
      custodianAccountId: 'custodian-owner',
      credentials: { token: 'tok-custodian', encryption: null },
      connectedServicesMaterializationBaseDir: join(directory, 'materialized'),
      registry: new ConnectedServiceRuntimeRegistry(),
      trackedSessions,
      getRequester: () => null,
      resolveRequesterSessionRuntimeContext: async (sessionId, _attribution, signal) => {
        signal?.throwIfAborted();
        callsBySessionId.set(sessionId, (callsBySessionId.get(sessionId) ?? 0) + 1);
        authResolveInFlight += 1;
        peakAuthResolveInFlight = Math.max(peakAuthResolveInFlight, authResolveInFlight);
        const spec = specBySessionId.get(sessionId);
        try {
          await abortableDelay(spec?.delayMs ?? 10, signal);
          completionOrder.push(sessionId);
          if (spec?.failResolve) {
            throw new Error('requester_session_not_current');
          }
          return null;
        } finally {
          authResolveInFlight -= 1;
        }
      },
      resolveQualifiedConnectedAccountV4Support: () => 'advertised',
      startup: {
        pluginRuntimeController,
      },
    });

    try {
      await fixture.runtime.initializeReattachedSessions();
      expect(peakAuthResolveInFlight).toBe(3);
      const recoveryOrder = ['auth-3', 'auth-2', 'auth-1'];
      expect(completionOrder).toEqual(recoveryOrder);

      // Saved Account choice reconciliation is a second, background read for each Session.
      await fixture.runtime.reconcileReattachedConnectedServiceCredentialProjection();
      expect(authResolveInFlight).toBe(0);
      expect(peakAuthResolveInFlight).toBe(3);
      expect(completionOrder).toEqual([...recoveryOrder, ...recoveryOrder]);
      expect(callsBySessionId).toEqual(new Map([
        ['auth-1', 2],
        ['auth-2', 2],
        ['auth-3', 2],
      ]));
    } finally {
      await fixture.dispose();
      await pluginRuntimeController.shutdown();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps a cloud Session on the pool chosen for it after the daemon restarts", async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-reattach-cloud-pool-'));
    const happyHomeDir = join(directory, 'home');
    const service = { pluginId: 'happier.agent.droid', localId: 'factory-cloud' };
    const purpose = { consumer: { pluginId: 'happier.agent.droid', localId: 'droid' }, purpose: 'factory-cloud' };
    // The person's saved choice for the cloud differs from what this Session started with.
    const owner = createConnectedAccountPurposeBindingOwner({
      store: { read: async () => ({ v: 1, bindings: [{ purpose, target: { kind: 'account', account: { service, accountId: 'saved-default' } } }] }),
        update: async () => { throw new Error('unexpected default change'); }, subscribe: () => ({ dispose: () => undefined }) },
      selectTarget: async () => { throw new Error('unexpected question'); },
      resolveTarget: async target => target.kind === 'account' ? { displayName: target.account.accountId, account: target.account }
        : { displayName: target.groupId, account: { service: target.service, accountId: 'current-member' } },
      materializeAccount: async () => { throw new Error('unexpected credential read'); },
      projectTargetAccounts: async () => { throw new Error('unexpected account listing'); },
      assertTargetAccountMaterializable: async () => { throw new Error('unexpected listed account'); },
    });
    const readBinding = () => owner.getBinding({ purpose, serviceRefs: [service], sessionId: 'cloud-session', signal: new AbortController().signal });
    const tracked = createReattachedSessionFixture({ pid: 8501, sessionId: 'cloud-session', directory, profileId: 'unused',
      materializationId: 'csm_cloud_session', includeSelectionsEnv: false, withRunnerIdentity: true });
    tracked.spawnOptions = { ...tracked.spawnOptions!, backendTarget: { kind: 'backend', backendId: 'droid', sourceKind: 'built_in' },
      runtimeDescriptorV1: { v: 1, agentId: 'droid', agent: { source: 'cloud' } },
      connectedServices: { v: 2, bindingsByServiceId: { 'happier.agent.droid/factory-cloud': { source: 'connected', selection: 'group', groupId: 'chosen-pool' } } } };
    const retainedAgent = createAgentSessionRunnerFactoryBinding({ v: 1, pluginId: 'happier.agent.droid', pluginVersion: '1.0.0', agentId: 'droid',
      localAgentId: 'droid', sourceCustody: { kind: 'managed', immutableGenerationId: 'generation-droid', installSource: 'localPath' },
      locator: { module: './agent/runtime.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
      normalizedModulePath: '/immutable/droid/runtime.mjs', loadMode: 'immutable-js' });
    const contributes = createResolvedContributionRegistry({ agents: [projectManifestAgentContribution({
      definition: PluginAgentContributionV2Schema.parse(DROID_PLUGIN_MANIFEST.contributes.agents?.[0]),
      provenance: 'first_party', source: { kind: 'bundled' }, pluginId: 'happier.agent.droid' })] });
    const pluginRuntimeController = createPluginReloadController({ happyHomeDir, resolveRuntimeRegistry: async () => {
      const registry = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir, contributes, pluginIds: [] });
      // The running child's retained plugin source is the installed-file boundary.
      return { ...registry, acquireRetainedRunnerAgentPurposeContributions: async () => ({ contributes, isCurrent: () => true, release: async () => {} }) };
    } });
    await (await pluginRuntimeController.acquireRuntimeRegistry()).release();
    await expect(readBinding()).resolves.toMatchObject({ target: { displayName: 'saved-default' } });
    const fixture = await createRequesterSessionControlRuntimeFixture({
      happyHomeDir, activeServerDir: join(happyHomeDir, 'servers', 'home'), serverId: 'home', serverHttpBaseUrl: 'http://127.0.0.1:9',
      machineId: 'machine-cloud-pool', custodianAccountId: 'person', credentials: { token: 'tok-person', encryption: null },
      connectedServicesMaterializationBaseDir: join(directory, 'materialized'), registry: new ConnectedServiceRuntimeRegistry(),
      trackedSessions: new Map([[tracked.trackingKey, tracked]]), getRequester: () => null,
      resolveQualifiedConnectedAccountV4Support: () => 'advertised',
      startup: { pluginRuntimeController, activateSessionPurposeBindings: owner.activateSessionPurposeBindings },
      beforeStartup: async () => {
        const home = { happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing };
        const authority = await publishAgentRuntimeDaemonServiceAuthority({ ...home, path: await createAgentRuntimeDaemonServiceAuthorityPath(home),
          sessionId: 'cloud-session', runner: { pid: tracked.pid, processStartTimeMs: tracked.processStartTimeMs!,
            processCommandHash: tracked.processCommandHash!, snapshotIdentity: 'snapshot:cloud-session' },
          retainedAgent, httpPort: 43210, expectedPluginHardRevocationRevision: 0, readPluginHardRevocationRevision: async () => 0 });
        tracked.agentRuntimeDaemonServiceAuthorityFilePath = authority.path;
        tracked.agentRuntimeDaemonServiceCapabilityHash = authority.capabilityDigest;
        tracked.runnerAgentSourceCustodyV1 = retainedAgent.sourceCustody;
      },
    });
    try {
      await fixture.runtime.initializeReattachedSessions();
      await expect(readBinding()).resolves.toMatchObject({ account: { accountId: 'current-member' }, target: { displayName: 'chosen-pool' } });
    } finally {
      await fixture.dispose();
      await pluginRuntimeController.shutdown();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('aborts pre-shutdown and mid-flight reattached session recovery cleanly via daemon shutdown cancellation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-reattach-shutdown-cancel-'));
    const serverId = 'home';
    const machineId = 'machine-shutdown-cancel';
    const specs = [
      { pid: 8501, sessionId: 'cancel-1', accountId: 'acct-c1', token: 'tok-c1', profileId: 'prof-c1' },
      { pid: 8502, sessionId: 'cancel-2', accountId: 'acct-c2', token: 'tok-c2', profileId: 'prof-c2' },
      { pid: 8503, sessionId: 'cancel-3', accountId: 'acct-c3', token: 'tok-c3', profileId: 'prof-c3' },
    ] as const;
    const specByToken = new Map<string, (typeof specs)[number]>(specs.map((spec) => [spec.token, spec]));

    // Case A: Pre-shutdown daemon skips all reattached recovery work.
    {
      let preResolveCalls = 0;
      let preHttpCalls = 0;
      const server = await startProfileLoopbackServer((req, res) => {
        if (req.method !== 'GET' || req.url !== '/v1/account/profile') {
          res.statusCode = 404;
          res.end();
          return;
        }
        preHttpCalls += 1;
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(buildConnectedProfileJson('acct-c1', 'prof-c1'));
      });
      const trackedSessions: TrackedSessionMap = new Map(
        specs.slice(0, 2).map((spec) => {
          const tracked = createReattachedSessionFixture({
            pid: spec.pid,
            sessionId: spec.sessionId,
            directory,
            profileId: spec.profileId,
            materializationId: `csm_pre_${spec.sessionId}`,
            withRunnerIdentity: true,
            attribution: { accountId: spec.accountId, serverId, machineId, installationId: 'installation' },
          });
          return [tracked.trackingKey, tracked] as const;
        }),
      );
      const registry = new ConnectedServiceRuntimeRegistry();
      const fixture = await createRequesterSessionControlRuntimeFixture({
        happyHomeDir: join(directory, 'home-pre'),
        activeServerDir: join(directory, 'home-pre', 'servers', serverId),
        serverId,
        serverHttpBaseUrl: server.baseUrl,
        machineId,
        custodianAccountId: 'custodian-owner',
        credentials: { token: 'tok-custodian', encryption: null },
        connectedServicesMaterializationBaseDir: join(directory, 'materialized-pre'),
        registry,
        trackedSessions,
        getRequester: () => null,
        resolveRequesterSessionRuntimeContext: async (sessionId, _attribution, signal) => {
          preResolveCalls += 1;
          signal?.throwIfAborted();
          const spec = specs.find((candidate) => candidate.sessionId === sessionId);
          return spec
            ? createMinimalRequesterContext({
                sessionId: spec.sessionId,
                accountId: spec.accountId,
                serverId,
                machineId,
                serverHttpBaseUrl: server.baseUrl,
                token: spec.token,
              })
            : null;
        },
        resolveQualifiedConnectedAccountV4Support: () => 'advertised',
      });
      try {
        await fixture.runtime.stopControlServer();
        preResolveCalls = 0;
        preHttpCalls = 0;
        await fixture.runtime.initializeReattachedSessions();
        expect(preResolveCalls).toBe(0);
        expect(preHttpCalls).toBe(0);
        expect(registry.listTargets()).toEqual([]);
      } finally {
        await fixture.dispose();
        await server.close();
      }
    }

    // Case B: Mid-flight daemon shutdown cancels overlapping HTTP reads, registers 0 targets, and skips auth recovery.
    {
      let httpInFlight = 0;
      let peakHttpInFlight = 0;
      let completedResponses = 0;
      let shutdownTriggered = false;
      let shutdownPromise: Promise<void> | null = null;
      let stopRuntime: (() => Promise<void>) | null = null;
      let postShutdownResolveCalls = 0;
      const pendingTimers = new Set<ReturnType<typeof setTimeout>>();

      const server = await startProfileLoopbackServer((req, res) => {
        if (req.method !== 'GET' || req.url !== '/v1/account/profile') {
          res.statusCode = 404;
          res.end();
          return;
        }
        const authHeader = req.headers.authorization ?? '';
        const token = authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length) : '';
        const spec = specByToken.get(token);
        if (!spec) {
          res.statusCode = 401;
          res.end();
          return;
        }
        httpInFlight += 1;
        peakHttpInFlight = Math.max(peakHttpInFlight, httpInFlight);
        if (!shutdownTriggered) {
          shutdownTriggered = true;
          const shutdownTimer = setTimeout(() => {
            pendingTimers.delete(shutdownTimer);
            shutdownPromise = stopRuntime?.() ?? null;
          }, 35);
          pendingTimers.add(shutdownTimer);
        }
        const timer = setTimeout(() => {
          pendingTimers.delete(timer);
          httpInFlight -= 1;
          completedResponses += 1;
          res.setHeader('Content-Type', 'application/json');
          res.end(buildConnectedProfileJson(spec.accountId, spec.profileId));
        }, 200);
        pendingTimers.add(timer);
        res.once('close', () => {
          if (!res.writableEnded) {
            clearTimeout(timer);
            pendingTimers.delete(timer);
            httpInFlight -= 1;
          }
        });
      });

      const trackedSessions: TrackedSessionMap = new Map(
        specs.map((spec) => {
          const tracked = createReattachedSessionFixture({
            pid: spec.pid,
            sessionId: spec.sessionId,
            directory,
            profileId: spec.profileId,
            materializationId: `csm_mid_${spec.sessionId}`,
            withRunnerIdentity: true,
            attribution: { accountId: spec.accountId, serverId, machineId, installationId: 'installation' },
          });
          return [tracked.trackingKey, tracked] as const;
        }),
      );
      const contextBySessionId = new Map<string, RequesterSessionRuntimeContext>(
        specs.map((spec) => [
          spec.sessionId,
          createMinimalRequesterContext({
            sessionId: spec.sessionId,
            accountId: spec.accountId,
            serverId,
            machineId,
            serverHttpBaseUrl: server.baseUrl,
            token: spec.token,
          }),
        ]),
      );
      const registry = new ConnectedServiceRuntimeRegistry();
      const fixture = await createRequesterSessionControlRuntimeFixture({
        happyHomeDir: join(directory, 'home-mid'),
        activeServerDir: join(directory, 'home-mid', 'servers', serverId),
        serverId,
        serverHttpBaseUrl: server.baseUrl,
        machineId,
        custodianAccountId: 'custodian-owner',
        credentials: { token: 'tok-custodian', encryption: null },
        connectedServicesMaterializationBaseDir: join(directory, 'materialized-mid'),
        registry,
        trackedSessions,
        getRequester: () => null,
        resolveRequesterSessionRuntimeContext: async (sessionId, _attribution, signal) => {
          if (shutdownPromise) {
            postShutdownResolveCalls += 1;
          }
          signal?.throwIfAborted();
          return contextBySessionId.get(sessionId) ?? null;
        },
        resolveQualifiedConnectedAccountV4Support: () => 'advertised',
      });
      stopRuntime = () => fixture.runtime.stopControlServer();

      try {
        await fixture.runtime.initializeReattachedSessions();
        await shutdownPromise;
        expect(peakHttpInFlight).toBe(3);
        expect(completedResponses).toBe(0);
        expect(postShutdownResolveCalls).toBe(0);
        expect(registry.listTargets()).toEqual([]);
      } finally {
        for (const timer of pendingTimers) clearTimeout(timer);
        pendingTimers.clear();
        await fixture.dispose();
        await server.close();
        await rm(directory, { recursive: true, force: true });
      }
    }
  });
});
