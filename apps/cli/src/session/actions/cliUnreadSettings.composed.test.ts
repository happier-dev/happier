import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tweetnacl from 'tweetnacl';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { SessionEffectiveAccessV1Schema, projectSessionAccessCapabilitiesV1, type ActionExecutorContext } from '@happier-dev/protocol';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration, reloadConfiguration } from '@/configuration';
import { addServerProfile } from '@/server/serverProfiles';
import { resolveAccountSettingsCachePath, writeAccountSettingsCacheAtomic } from '@/settings/accountSettings/accountSettingsCache';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { prepareAccountSettingsV2Content } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const sessionId = 'c123456789012345678901234';
const tokenFor = (homeId: string) => `${encode({ alg: 'none' })}.${encode({ sub: 'owner', session: homeId, tokenEpoch: 1,
  provenance: { v: 1, kind: 'account', authority: 'present_user' } })}.signature`;
type Rows = Readonly<Record<string, Readonly<{ enabled?: boolean; approvalRequiredSurfaces?: readonly string[] }>>>;
const settingsOf = (actions: Rows) => ({ actionsSettingsV1: { v: 1, actions } });

let homeDir = '';
beforeEach(async () => {
  homeDir = await mkdtemp(join(tmpdir(), 'happier-unread-settings-'));
  vi.stubEnv('HAPPIER_HOME_DIR', homeDir);
  for (const key of ['HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_ACTIVE_SERVER_ID']) {
    vi.stubEnv(key, undefined);
  }
  reloadConfiguration();
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  reloadConfiguration();
  resetInMemoryAccountSettingsContextForTests();
  await rm(homeDir, { recursive: true, force: true });
});

/** The Home as an HTTP boundary: it answers everything except, on demand, the settings, and keeps every write it receives. */
async function createHome(options: Readonly<{ rows?: Rows | null; stored?: Rows; homeId?: string }> = {}) {
  const homeId = options.homeId ?? 'home';
  let rows = options.rows ?? null;
  const writes: string[] = [];
  const keys = tweetnacl.box.keyPair();
  const mode = options.stored ? 'e2ee' as const : 'plain' as const;
  const server = createServer(async (request, response) => {
    for await (const _chunk of request) { /* The body is not needed here. */ }
    const path = new URL(request.url ?? '/', 'http://home').pathname;
    const send = (value: unknown, status = 200) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    if (request.method !== 'GET' && request.method !== 'HEAD') writes.push(`${request.method} ${path}`);
    if (path === '/v1/account/encryption') return send({ mode, updatedAt: 1 });
    if (path === '/v1/account/encryption/currentness') return send(createAccountEncryptionCurrentnessFixture(mode === 'plain' ? { mode }
      : { mode, version: 1, updatedAt: 1, contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(keys.publicKey) }));
    if (path.startsWith('/v1/features')) return send({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } });
    if (path === '/v2/account/settings') return rows ? send({ content: { t: 'plain', v: settingsOf(rows) }, version: 1 }) : send({ error: 'unavailable' }, 503);
    if (path === `/v2/sessions/${sessionId}`) return send({ session: {
      id: sessionId, seq: 0, createdAt: 1, updatedAt: 1, active: false, activeAt: 1, encryptionMode: 'plain', metadataLayoutVersion: 0, metadataVersion: 1,
      metadata: JSON.stringify({ path: '/repo', host: 'host' }), agentState: null, agentStateVersion: 1, dataEncryptionKey: null,
      effectiveAccess: SessionEffectiveAccessV1Schema.parse({ v: 1, level: 'owner', sources: [{ kind: 'owner' }],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) }) } });
    return send({ error: 'missing_fixture_endpoint' }, 404);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a loopback listener');
  const origin = `http://127.0.0.1:${address.port}`;
  const credentials = { token: tokenFor(homeId), credentialProvenance: 'stored_session' as const,
    encryption: mode === 'plain' ? null : { type: 'dataKey' as const, machineKey: keys.secretKey, publicKey: keys.publicKey } };
  if (options.stored) {
    const settingsContent = prepareAccountSettingsV2Content({ credentials, raw: settingsOf(options.stored), envelopeKind: 'encrypted',
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) });
    await runWithServerHttpBaseUrl({ serverId: homeId, serverApiUrl: origin }, () => writeAccountSettingsCacheAtomic(resolveAccountSettingsCachePath(credentials),
      { version: 2, cachedAt: 1, settingsContent, settingsVersion: 1 }));
  }
  const executor = createCliActionExecutorFromCredentials({ serverId: homeId, serverIdentityId: homeId, serverApiUrl: origin, credentials });
  return { origin, writes, executor, answerSettings: (next: Rows) => { rows = next; } };
}

const callers = {
  'a person at the CLI': { surface: 'cli', authority: 'present_user', actionRequestId: 'request' },
  'an automation at the CLI': { surface: 'cli', authority: 'account_automation', actionRequestId: 'request' },
  'an Agent': { surface: 'agent', authority: 'account_automation', serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'owner',
    defaultSessionId: sessionId, actionRequestId: 'request', approvalProfileId: null, callerPermissionMode: 'yolo',
    actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } },
} satisfies Record<string, ActionExecutorContext>;
const archived = `POST /v2/sessions/${sessionId}/archive`;
const asked = expect.stringContaining('/v1/artifacts');

describe('CLI Actions while the Account settings could not be read', () => {
  it.each(Object.entries(callers))('refuses a change for %s until the settings are read', async (_name, context) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const home = await createHome();
    const refusal = { ok: false, errorCode: 'server_unreachable', error: "Your settings couldn't be read from the Home. Try again when it answers." };
    expect(await home.executor.execute('session.archive', { sessionId }, context)).toMatchObject(refusal);
    expect(await home.executor.execute('session.title.set', { sessionId, title: 'New' }, context)).toMatchObject(refusal);
    expect(home.writes).toEqual([]);

    home.answerSettings({});
    // The pause after the failed reads is shorter than the time read settings stay current.
    vi.setSystemTime(Date.now() + 60_000);
    await home.executor.execute('session.archive', { sessionId }, context);
    expect(home.writes).toEqual([archived]);
  });

  it('uses the selected Home policy with the same Account id as the focused Home', async () => {
    const focused = await createHome({ homeId: 'home-p', rows: { 'session.archive': { enabled: false } } });
    const selected = await createHome({ homeId: 'home-q', rows: {} });
    await addServerProfile({ name: 'home-p', serverUrl: focused.origin, webappUrl: focused.origin, use: true });
    await addServerProfile({ name: 'home-q', serverUrl: selected.origin, webappUrl: selected.origin, use: false });
    reloadConfiguration();
    expect(configuration.activeServerId).toBe('home-p');

    const archive = (home: typeof focused) => home.executor.execute('session.archive', { sessionId }, callers['a person at the CLI']);
    expect(await archive(focused)).toMatchObject({ ok: false, errorCode: 'action_disabled' });
    await archive(selected);
    expect(selected.writes).toEqual([archived]);
    expect(await archive(focused)).toMatchObject({ ok: false, errorCode: 'action_disabled' });
    expect(focused.writes).toEqual([]);
    expect(configuration.activeServerId).toBe('home-p');
  });

  it('lets a person answer an Ask', async () => {
    const { executor } = await createHome();
    // The Ask itself is missing on this Home, so the answer ends there and not at the settings.
    const answer = await executor.execute('approval.request.decide', { artifactId: 'ask', decision: 'reject' }, callers['a person at the CLI']);
    expect(answer).toMatchObject({ ok: false });
    expect(answer).not.toMatchObject({ errorCode: 'server_unreachable' });
  });

  it('goes on with reading, with a decided change and with Stop\'s own rules', async () => {
    const { writes, executor } = await createHome();
    expect(await executor.execute('secrets.list', {}, callers['an Agent'])).toMatchObject({ ok: true });
    expect(await executor.execute('session.stop', { sessionId }, callers['an Agent'])).toMatchObject({ ok: false, error: 'target_outside_led_subtree' });
    expect(writes).toEqual([]);
    await executor.execute('session.archive', { sessionId }, { ...callers['an Agent'], bypassApprovals: true });
    expect(writes).toEqual([archived]);
  });

  describe.each(['read', 'stored'] as const)('with %s settings', source => {
    it.each(['session.stop', 'session.archive'] as const)('keeps Off and Ask of %s', async actionId => {
      const run = async (row: Rows[string]) => {
        const rows = { [actionId]: row };
        const { writes, executor } = await createHome(source === 'read' ? { rows } : { stored: rows });
        return { result: await executor.execute(actionId, { sessionId }, callers['an Agent']), writes };
      };
      const off = await run({ enabled: false });
      expect(off).toMatchObject({ result: { ok: false, errorCode: 'action_disabled' }, writes: [] });
      resetInMemoryAccountSettingsContextForTests();
      await rm(homeDir, { recursive: true, force: true });
      const ask = await run({ approvalRequiredSurfaces: ['agent'] });
      expect(ask.writes).toContainEqual(asked);
      expect(ask.writes).not.toContain(archived);
    });
  });

  it('changes something on a stored copy that allows it', async () => {
    const { writes, executor } = await createHome({ stored: {} });
    await executor.execute('session.archive', { sessionId }, callers['an Agent']);
    expect(writes).toEqual([archived]);
  });
});
