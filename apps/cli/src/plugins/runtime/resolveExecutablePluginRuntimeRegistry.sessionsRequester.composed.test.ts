import fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import {
  defineProtocolObject,
  defineProtocolString,
} from '@happier-dev/plugin-sdk/protocol';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import {
  createAccountEncryptionCurrentnessFixture,
  createSessionRecordFixture,
} from '@/testkit/backends/sessionFixtures';

const token = (accountId: string) =>
  `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
const installed = {
  token: token('installed-account'),
  encryption: null,
} as const;
const requesterCredentials = {
  token: token('requester-account'),
  encryption: null,
} as const;
const machineId = 'sessions-requester-machine';
const homeUrl = 'http://sessions-requester-home.test';
const sessionsByToken = new Map([
  [installed.token, 'c-installed-session-00000000'],
  [requesterCredentials.token, 'c-requester-session-00000000'],
]);

// Stored credentials and Home HTTP are the system boundaries. Registry
// service binding, plugin SDK services and the Session inventory stay real.
vi.mock('@/persistence', async (original) => ({
  ...(await original<typeof import('@/persistence')>()),
  readStoredCredentials: async () => installed,
}));
// The Account update socket is the push boundary for currentness observations.
vi.mock('socket.io-client', async original => ({
  ...await original<typeof import('socket.io-client')>(),
  io: () => createApiSessionSocketStub({}),
}));
afterEach(() => {
  vi.unstubAllGlobals();
});

const pluginId = 'example.sessions-requester';
const reader = definePlugin({
  id: pluginId,
  version: '1.0.0',
  entrypoints: { daemon: './daemon.mjs' },
  hostAccess: {
    required: [
      {
        id: 'sessions',
        capability: 'sessions',
        reason: 'Read the selected Session summary',
        scope: { access: ['read'] },
      },
    ],
    optional: [],
  },
  actions: {
    read: {
      title: 'Read Session',
      surfaces: ['cli', 'agent'],
      dangerLevel: 'safe',
      hostAccess: ['sessions'],
      inputSchema: defineProtocolObject(
        { sessionId: defineProtocolString() },
        { policy: 'closed' },
      ),
      async run(input, context) {
        try {
          const session = await context.services.sessions.get(input.sessionId);
          return { found: session !== null };
        } catch (error) {
          return { refused: (error as { code?: string }).code ?? 'unknown' };
        }
      },
    },
  },
});

function rootFor(accountId: string, sessionActionOrigin: boolean) {
  return ExternalActionExecutionAuthorizationV1Schema.parse({
    v: 1,
    token: `root-${accountId}`,
    binding: {
      accountId,
      custodianAccountId: 'installed-account',
      authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: 'plain',
      serverIdentityId: 'srv_sessions_requester',
      machineId,
      installationId: 'installation-1',
      actionId: 'action.invoke',
      admittedMachineRole: 'use',
      requestId: `request-${accountId}`,
      requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId },
      ...(sessionActionOrigin
        ? {
            sessionActionSource: { machineId, installationId: 'installation-1' },
            sessionActionOrigin: {
              v: 1,
              caller: { kind: 'session', sessionId: 'c-agent-session-0000000000', starterDepth: 0, turnDepth: 0 },
              sourceTurnId: 'turn-1',
              callerPermissionMode: null,
              requestId: `request-${accountId}`,
            },
          }
        : {}),
    },
  });
}

it.each([
  ['same Account', 'none'],
  ['member requester with admitted custody', 'member'],
  ['agent Session requester with admitted custody', 'agent'],
  ['another person without admitted custody', 'foreign'],
] as const)(
  'plugin Session reads for %s use only that Account',
  async (_label, requester) => {
    const home = fastify();
    const sessionReads: string[] = [];

    home.get('/v1/account/encryption/currentness', async () =>
      createAccountEncryptionCurrentnessFixture({ mode: 'plain' }),
    );
    home.get('/v2/sessions/:sessionId', async (request, reply) => {
      const bearer = String(request.headers.authorization ?? '').replace(
        /^Bearer /u,
        '',
      );
      sessionReads.push(bearer);
      const sessionId = (request.params as { sessionId: string }).sessionId;
      return sessionsByToken.get(bearer) === sessionId
        ? {
            session: createSessionRecordFixture({
              id: sessionId,
              encryptionMode: 'plain',
              metadata: JSON.stringify({ machineId }),
            }),
          }
        : reply.status(404).send({ error: 'Session not found' });
    });
    const restoreHttp = installAxiosFastifyAdapter({
      app: home,
      origin: homeUrl,
    });
    const runtime = await runWithServerHttpBaseUrl(homeUrl, () =>
      createAuthoredAdmittedPluginRuntimeFixture({
        plugins: [
          {
            manifest: reader.manifest,
            files: { 'daemon.mjs': 'export function activate() {}' },
            instantiateCommittedModule: () => ({ activate: reader.activate }),
          },
        ],
        async resolveContributes(happyHomeDir) {
          return createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external',
          }));
        },
        runtimeOptions: { resolveCurrentMachineId: () => machineId },
      }),
    );
    try {
      const requesterAccount =
        requester === 'member' || requester === 'agent'
          ? createInvocationSavedSecretOperationContextV1({
              credentials: requesterCredentials,
              serverHttpBaseUrl: homeUrl,
              isCurrent: async () => true,
              snapshot: {
                source: 'network',
                settings: accountSettingsParse({}),
                settingsVersion: 1,
                loadedAtMs: 1,
                settingsSecretsReadKeys: [],
                scopeKey: resolveAccountSettingsScopeKey(requesterCredentials),
              },
            })
          : undefined;
      const actorAccountId =
        requester === 'foreign' ? 'other-account' : 'requester-account';
      const approvalContext =
        requester === 'none'
          ? undefined
          : {
              surface: 'agent' as const,
              externalActionExecutionAuthorization: rootFor(
                actorAccountId,
                requester === 'agent',
              ),
              machineAdmission: {
                actorAccountId,
                machineId,
                installationId: 'installation-1',
              },
              verifyMachineAdmissionCurrent: async () => true,
            };
      const read = async (sessionId: string) => {
        const result = await runWithServerHttpBaseUrl(homeUrl, () =>
          runtime.registry.targetActionInvocations!.invoke({
            pluginId,
            localId: 'read',
            input: { sessionId },
            surface: 'cli',
            ...(approvalContext ? { approvalContext } : {}),
            ...(requesterAccount ? { requesterAccount } : {}),
          }),
        );
        expect(result.status, JSON.stringify(result)).toBe('executed');
        return 'value' in result ? result.value : undefined;
      };
      const installedSession = sessionsByToken.get(installed.token)!;
      const requesterSession = sessionsByToken.get(requesterCredentials.token)!;
      if (requester === 'none') {
        expect(await read(installedSession)).toEqual({ found: true });
        expect(sessionReads).toEqual([installed.token]);
      } else if (requester === 'foreign') {
        expect(await read(installedSession)).toEqual({ refused: 'plugin_sessions_not_authenticated' });
        expect(sessionReads).toEqual([]);
      } else {
        // The installed Account's Session is not the requester's to read.
        expect(await read(installedSession)).toEqual({ found: false });
        expect(await read(requesterSession)).toEqual({ found: true });
        expect(sessionReads).toEqual([
          requesterCredentials.token,
          requesterCredentials.token,
        ]);
      }
    } finally {
      try {
        await runtime.dispose();
      } finally {
        restoreHttp();
        await home.close();
      }
    }
  },
);
