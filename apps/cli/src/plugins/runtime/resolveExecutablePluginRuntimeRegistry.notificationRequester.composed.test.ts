import fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import { notificationCatalogFixture, notificationSettingsFixture } from '@/notifications/activity/activityNotification.testkit';
import { writeStoredCredentialsForServerId } from '@/persistence';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createRequesterHopFixture } from '@/testkit/auth/requesterHop';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createOtherComputerSignInToken } from '@/testkit/http/otherComputerSignIn';

// Expo is the outward push boundary.
const push = vi.hoisted(() => ({ devices: [] as unknown[] }));
vi.mock('expo-server-sdk', () => ({ Expo: class {
  static isExpoPushToken() { return true; }
  chunkPushNotifications(messages: readonly unknown[]) { return [messages]; }
  async sendPushNotificationsAsync(messages: readonly Readonly<{ to: unknown }>[]) {
    push.devices.push(...messages.map(message => message.to));
    return messages.map(() => ({ status: 'ok' as const }));
  }
} }));
afterEach(() => { resetActiveAccountSettingsSnapshotForTests(); push.devices.length = 0; });

const homeUrl = 'http://notice-home.test';
const machineId = 'machine';
const people = createRequesterHopFixture({
  installed: { accountId: 'owner', kind: 'terminal' }, requester: { accountId: 'guest', kind: 'terminal' },
  foreign: { accountId: 'other', kind: 'terminal' }, sessionId: 'c-agent-session-0000000000',
});
const pluginId = 'example.notices';
const plugin = definePlugin({
  id: pluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
  notifications: { regression: { kind: 'plugin', title: 'Regression', eventIds: [] },
    choices: { kind: 'plugin', title: 'Choices', eventIds: [], defaultChannels: ['phone'] } },
  notificationChannels: { phone: { declaration: { title: 'Phone', kind: 'expo_push' }, sender: async () => ({ status: 'delivered' }) } },
  actions: { 'read-choices': {
    title: 'Choices', execution: { target: 'daemon' }, scopes: ['global'], surfaces: ['cli', 'agent'], dangerLevel: 'safe', inputSchema: defineProtocolObject({}, { policy: 'closed' }),
    async run(_input, context) { return { push: (await context.services.notifications.preferences('choices')).enabled }; },
  }, crawl: {
    title: 'Crawl', execution: { target: 'daemon' }, scopes: ['global'], surfaces: ['cli', 'agent'], dangerLevel: 'safe', inputSchema: defineProtocolObject({}, { policy: 'closed' }),
    async run(_input, context) {
      try {
        const sent = await context.services.notifications.send({ clientRequestId: 'crawl', categoryId: 'regression', title: 'Regression',
          itemId: 'crawl', type: 'blocked', resolved: false });
        return { deliveries: sent.deliveries.map(delivery => delivery.status), replayed: sent.replayed };
      } catch (error) {
        return { refused: (error as { code?: string }).code ?? String(error) };
      }
    },
  } },
});
const switches = (pushEnabled: boolean) => notificationSettingsFixture({ attentionDeliveryPolicyV1: { v: 1, channels: { expo_push: { enabled: pushEnabled } } } });
const snapshotOf = (credentials: typeof people.installed.credentials, pushEnabled: boolean) => {
  const settings = switches(pushEnabled);
  return { source: 'network' as const, settings, settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
    scopeKey: resolveAccountSettingsScopeKey(credentials), notificationChannelCatalog: notificationCatalogFixture(settings).notificationChannelCatalog };
};

async function setup(ownerPush = true) {
  await writeStoredCredentialsForServerId(configuration.activeServerId, people.installed.credentials);
  setActiveAccountSettingsSnapshot(snapshotOf(people.installed.credentials, ownerPush));
  const home = fastify();
  const notices: (string | null)[] = [];
  const accountOf = (request: Readonly<{ headers: Readonly<Record<string, unknown>> }>) =>
    readAccountIdFromToken(String(request.headers.authorization ?? '').replace(/^Bearer /u, ''));
  home.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
  home.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
  home.get('/v1/artifacts', async request => artifactListResponse(request.url, []));
  home.get('/v1/artifacts/:id', async (_request, reply) => reply.status(404).send({ error: 'artifact_not_found' }));
  home.post('/v1/artifacts', async request => {
    notices.push(accountOf(request));
    return { ...request.body as object, headerVersion: 1, bodyVersion: 1, ownerAccountId: accountOf(request), access: 'owner',
      publicAudience: 'none', encryptionMode: 'plain', seq: 1, createdAt: 1, updatedAt: 1 };
  });
  home.get('/v1/push-tokens', async request => ({ tokens: [{ id: 'device', token: `ExponentPushToken[${accountOf(request)}]` }] }));
  const restoreHttp = installAxiosFastifyAdapter({ app: home, origin: homeUrl });
  const runtime = await runWithServerHttpBaseUrl(homeUrl, () => createAuthoredAdmittedPluginRuntimeFixture({ coldStart: true,
    plugins: [{ manifest: plugin.manifest, includeAvailability: true, files: { 'daemon.mjs': 'export function activate() {}' },
      instantiateCommittedModule: () => ({ activate: plugin.activate }) }],
    runtimeOptions: { resolveCurrentMachineId: () => machineId },
  }));
  await runWithServerHttpBaseUrl(homeUrl, () => runtime.registry.activateContributionsOnDemand(
    ['crawl', 'read-choices'].map(localId => ({ pluginId, family: 'actions' as const, localId }))));
  return {
    notices,
    async crawl(asker: 'owner' | 'guest', signIn?: Readonly<{ push?: boolean; settingsWithheld?: true; onFirstUse?: true }>, localId = 'crawl') {
      const accountId = asker === 'owner' ? people.installed.accountId : people.requester.accountId;
      // What a person's work brings to somebody else's computer: the sign-in the Home made for it.
      const credentials = { ...people.requester.credentials, token: createOtherComputerSignInToken(people.requester.accountId, machineId) };
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `root-${accountId}`, binding: {
        accountId, custodianAccountId: people.installed.accountId, authentication: { kind: 'account', tokenEpoch: 1 },
        accountEncryptionMode: 'plain', serverIdentityId: 'srv_notices', machineId, installationId: 'installation', actionId: 'action.invoke',
        admittedMachineRole: 'manage', requestId: `request-${accountId}`, requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId } } });
      const result = await runWithServerHttpBaseUrl(homeUrl, () => runtime.registry.targetActionInvocations!.invoke({
        pluginId, localId, input: {}, surface: 'cli',
        approvalContext: { surface: 'agent', externalActionExecutionAuthorization: authorization,
          machineAdmission: { actorAccountId: accountId, machineId, installationId: 'installation' }, verifyMachineAdmissionCurrent: async () => true },
        ...(asker === 'guest' && signIn ? { requesterAccount: createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: homeUrl,
          isCurrent: async () => true, ...(signIn.onFirstUse
            ? { snapshot: null, loadSettingsSnapshot: async () => snapshotOf(credentials, signIn.push ?? true) }
            : { snapshot: snapshotOf(credentials, signIn.push ?? true) }), ...(signIn.settingsWithheld ? { settingsWithheld: true } : {}) }) } : {}),
        ...(asker === 'guest' && !signIn ? { requesterSavedSecretCustodyWithheld: true } : {}),
      }));
      return 'value' in result ? result.value : result;
    },
    async dispose() { try { await runtime.dispose(); } finally { restoreHttp(); await home.close(); } },
  };
}

it("notifies the person whose Agent did the work, never the computer's owner", async () => {
  const f = await setup();
  try {
    expect(await f.crawl('owner')).toEqual({ deliveries: ['accepted'], replayed: false });
    // The same crawl by somebody else is their notice, not a repeat of the owner's.
    expect(await f.crawl('guest', {})).toEqual({ deliveries: ['accepted'], replayed: false });
    expect(f.notices).toEqual(['owner', 'guest']);
    expect(push.devices).toEqual(['ExponentPushToken[owner]', 'ExponentPushToken[guest]']);
  } finally { await f.dispose(); }
});

it.each([
  { name: 'the guest turned push off', ownerPush: true, guestPush: false, devices: [] },
  { name: 'only the owner turned push off', ownerPush: false, guestPush: true, devices: ['ExponentPushToken[guest]'] },
])("follows the guest's own notification choice: $name", async ({ ownerPush, guestPush, devices }) => {
  const f = await setup(ownerPush);
  try {
    await f.crawl('guest', { push: guestPush });
    expect(f.notices).toEqual(['guest']);
    expect(push.devices).toEqual(devices);
  } finally { await f.dispose(); }
});

it.each([
  { name: 'without a sign-in', signIn: undefined, refused: 'requester_account_material_unavailable' },
  { name: 'whose settings stay locked here', signIn: { settingsWithheld: true as const }, refused: 'requester_account_material_unavailable' },
])('sends nothing for a guest $name', async ({ signIn, refused }) => {
  const f = await setup();
  try {
    expect(await f.crawl('guest', signIn)).toEqual({ refused });
    expect(f.notices).toEqual([]);
    expect(push.devices).toEqual([]);
  } finally { await f.dispose(); }
});

it("answers a guest's question about their choices with their own", async () => {
  const f = await setup(false);
  try {
    expect(await f.crawl('owner', undefined, 'read-choices')).toEqual({ push: false });
    expect(await f.crawl('guest', { push: true }, 'read-choices')).toEqual({ push: true });
    expect(await f.crawl('guest', { push: false, onFirstUse: true }, 'read-choices')).toEqual({ push: false });
  } finally { await f.dispose(); }
});

it.each([
  { name: 'known only by the admission', signIn: undefined },
  { name: 'with a sign-in whose settings stay locked here', signIn: { settingsWithheld: true as const } },
])("answers off, not the owner's choices, for a guest $name", async ({ signIn }) => {
  const f = await setup();
  try {
    expect(await f.crawl('owner', undefined, 'read-choices')).toEqual({ push: true });
    expect(await f.crawl('guest', signIn, 'read-choices')).toEqual({ push: false });
  } finally { await f.dispose(); }
});
