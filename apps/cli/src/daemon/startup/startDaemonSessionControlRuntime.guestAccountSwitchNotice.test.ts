import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';

import type { startDaemonControlServer } from '@/daemon/controlServer';
import type { handleConnectedServiceRuntimeAuthFailureForSession } from '../connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailureForSession';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createWithheldRequesterAccountSettings } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createNotificationAccountSnapshotFixture } from '@/testkit/notificationAccountSnapshot';
import { legacyPidSessionTrackingKey } from '../sessions/sessionTrackingKey';
import { createRequesterSessionControlRuntimeFixture } from '../testkit/requesterSessionControlRuntimeFixture';

type ControlInput = Parameters<typeof startDaemonControlServer>[0];
type FailureInput = Parameters<typeof handleConnectedServiceRuntimeAuthFailureForSession>[0];
const daemon = vi.hoisted(() => ({ control: null as unknown, failure: null as unknown }));
// The physical listener, and the decision to switch, which needs a running Agent. What the daemon does
// with the switch it reports (whose Settings, which channels, the HTTP delivery) is real.
vi.mock('@/daemon/controlServer', () => ({
  startDaemonControlServer: async (input: unknown) => { daemon.control = input; return { port: 44322, stop: async () => {} }; },
}));
vi.mock('../connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailureForSession', async load => ({
  ...await load<object>(),
  handleConnectedServiceRuntimeAuthFailureForSession: async (input: unknown) => { daemon.failure = input; return { status: 'not_recoverable' }; },
}));

/** Reports one automatic switch of a Session and returns the channels that were told. */
async function switchAccount(session: "guest's" | "encrypted guest's"): Promise<readonly (string | undefined)[]> {
  const received: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    if (request.url?.startsWith('/channel/')) received.push(request.url);
    else response.statusCode = 404;
    request.resume().on('end', () => { response.setHeader('content-type', 'application/json'); response.end('{}'); });
  });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  const directory = await mkdtemp(join(tmpdir(), 'happier-guest-switch-'));
  const home = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const channel = (id: string) => ({ v: 1, id, kind: 'webhook', enabled: true, topics: { connectedServiceAccountSwitch: true },
    signingSecretRef: null, url: `${home}/channel/${id}` });
  const credentials = { token: 'guest', encryption: null };
  const withheld = session === "encrypted guest's";
  const snapshot = withheld ? createWithheldRequesterAccountSettings(credentials, 1)
    : createNotificationAccountSnapshotFixture({ scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token), channels: [channel('guest')] });
  const attribution = { serverId: 'home', accountId: 'guest', machineId: 'machine', installationId: 'installation' };
  const trackingKey = legacyPidSessionTrackingKey(7811);
  const staged: unknown[] = [];
  const guest = { api: { push: () => null }, readAccountSettingsSnapshot: () => snapshot, isCurrent: async () => true,
    daemonSessionMutationCustody: { stageTranscriptEvent: async (event: unknown) => { staged.push(event); return { persisted: true, delivered: true }; } },
    bootstrap: { credentials, attribution, serverHttpBaseUrl: home, getBoundSessionId: () => 'session',
      savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({ credentials, snapshot, serverHttpBaseUrl: home,
        ...(withheld ? { settingsWithheld: true } : {}), isCurrent: async () => true }) } };
  const fixture = await createRequesterSessionControlRuntimeFixture({ happyHomeDir: directory, activeServerDir: join(directory, 'servers', 'home'),
    serverId: 'home', serverHttpBaseUrl: home, machineId: 'machine', custodianAccountId: 'owner', credentials: { token: 'owner', encryption: null },
    connectedServicesMaterializationBaseDir: join(directory, 'materialized'), registry: new ConnectedServiceRuntimeRegistry(),
    trackedSessions: new Map([[trackingKey, { trackingKey, pid: 7811, startedBy: 'daemon', happySessionId: 'session',
      requesterWorkAttributionV1: attribution }]]), getRequester: () => null, resolveQualifiedConnectedAccountV4Support: () => 'advertised',
    resolveRequesterSessionRuntimeContext: async () => guest as never });
  onTestFinished(async () => {
    await fixture.dispose();
    resetActiveAccountSettingsSnapshotForTests();
    await new Promise<void>(resolve => { server.close(() => resolve()); });
    await rm(directory, { recursive: true, force: true });
  });
  setActiveAccountSettingsSnapshot(createNotificationAccountSnapshotFixture({ channels: [channel('owner')] }));
  await (daemon.control as ControlInput).handleConnectedServiceRuntimeAuthFailure!({ sessionId: 'session', switchesThisTurn: 0,
    classification: { kind: 'usage_limit', serviceId: 'openai-codex', profileId: 'first', groupId: null, resetsAtMs: null,
      planType: null, rateLimits: null, source: 'structured_provider_error' } });
  await (daemon.failure as FailureInput).emitSessionEvent!('session', { type: 'connected_service_account_switch', serviceId: 'openai-codex',
    groupId: 'pool', fromProfileId: 'first', toProfileId: 'second', reason: 'usage_limit', mode: 'hot_apply', generation: 1 });
  // The Session itself still says it, whether or not a notice can be sent.
  expect(staged).toHaveLength(1);
  return received;
}

it.each([
  ["guest's", ['/channel/guest']],
  // This computer can't read an encrypted guest's Settings: nobody else gets the notice instead.
  ["encrypted guest's", []],
] as const)("tells only the person a Session belongs to that it goes on with another account: %s Session", async (session, told) => {
  expect(await switchAccount(session)).toEqual(told);
});
