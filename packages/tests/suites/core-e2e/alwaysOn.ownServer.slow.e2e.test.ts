// @happier-test-required-tools docker
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { homeDomainActionTransportV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { hostedServerProviders } from '../../../../apps/server/sources/app/workers/hostedServerProviderWeb.testkit';
import { createTestAuth } from '../../src/testkit/auth';
import { startDockerServers } from '../../src/testkit/dockerServers';
import { createTempDirHandle } from '../../src/testkit/fs/tempDir';
import { startHttpRequestRecordingProxy } from '../../src/testkit/httpRequestRecordingProxy';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { waitFor } from '../../src/testkit/timing';
import { createEphemeralTlsServerFixture } from '../../src/testkit/tls/ephemeralTlsServerFixture.mjs';

type Run = Readonly<{ id: string; state: string; producedSessionId?: string | null; claimedByMachineId?: string | null; errorCode?: string | null }>;

let scratch: Awaited<ReturnType<typeof createTempDirHandle>>;
let servers: Awaited<ReturnType<typeof startDockerServers>>;
let server: Awaited<ReturnType<typeof startServerLight>>;
const token = 'hetzner_stand_in';
const cleanups: Array<() => unknown> = [];
beforeAll(async () => {
  scratch = await createTempDirHandle({ prefix: 'own-server-' });
  cleanups.push(() => scratch.cleanup());
  servers = await startDockerServers(join(scratch.path, 'servers'), token);
  cleanups.push(() => servers.dispose());
  const tls = await createEphemeralTlsServerFixture({ additionalIpAddresses: [servers.homeHost] });
  cleanups.push(() => tls.cleanup());
  const port = await reserveAvailablePort();
  const ingress = await startHttpRequestRecordingProxy({ targetBaseUrl: `http://127.0.0.1:${port}`, listenHost: servers.homeHost,
    tls: { key: await readFile(tls.privateKeyPath), cert: await readFile(tls.leafCertificatePath) } });
  cleanups.push(() => ingress.stop());
  server = await startServerLight({ testDir: scratch.path, dbProvider: 'sqlite', port, extraEnv: {
    HAPPIER_CANONICAL_SERVER_URL: ingress.baseUrl, HAPPIER_PUBLIC_SERVER_URL: ingress.baseUrl,
    HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
    ...await servers.env(tls.caCertificatePath),
  } });
  cleanups.push(() => server.stop());
}, 2_700_000);
afterAll(async () => { for (const cleanup of cleanups.reverse()) await cleanup(); }, 120_000);

it('makes a plain Account\'s own server on schedule, and uses it again after it was off, with no device of theirs on', async () => {
  const person = await createTestAuth(server.baseUrl, { allowPlain: true });
  const accountId = readAccountIdFromToken(person.token)!;
  const call = async <T>(path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}): Promise<T> => {
    const response = await fetch(server.baseUrl + path, { method, headers: { authorization: `Bearer ${person.token}`, ...headers,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    expect(response.status, `${method} ${path}: ${text.slice(0, 2_000)}`).toBe(200);
    return JSON.parse(text) as T;
  };
  const { homeConnectionDescriptor } = await call<{ homeConnectionDescriptor: { homeServerIdentityId: string } }>('/v1/features/authenticated');
  const homeId = homeConnectionDescriptor.homeServerIdentityId;
  const termsAcceptance = { version: HAPPIER_CLOUD_TERMS_VERSION };
  const resourceId = randomUUID();
  const secret = await call<{ revision: number }>(homeDomainActionTransportV1('secrets.shared.create').path, 'POST', {
    resourceId, displayName: 'My servers', kind: 'token', encryptionMode: 'plain', termsAcceptance,
    storedContent: { t: 'plain', v: { v: 1, name: 'My servers', kind: 'token', value: token,
      hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_machine_wake' }] } },
  });
  const presetId = randomUUID();
  expect(await call('/v1/machines/presets/create', 'POST', {
    homeId, id: presetId, owner: { kind: 'account', accountId }, contentEncryptionMode: 'plain',
    retention: { kind: 'unused', afterMs: 60_000, effect: 'stop' }, recipients: [],
    content: { t: 'plain', v: { v: 1, name: 'My server', hostedProviderSecretRef: { resourceId, resourceRevision: secret.revision },
      launch: { name: 'My server', schemaVersion: 1, ...hostedServerProviders.hetzner } } },
  })).toMatchObject({ kind: 'saved' });
  const automationId = randomUUID();
  await call('/v3/automations', 'POST', {
    automationId, name: 'Morning check', enabled: true, termsAcceptance,
    triggers: [{ triggerId: randomUUID(), trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: Date.now() + 5_000 } } }],
    executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null, presetTarget: { homeId, presetId },
      workflow: { t: 'plain', v: { workspace: { directory: '/tmp' }, executionTarget: { kind: 'session' }, inlineDefinition: {
        version: 1, inputs: [],
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
        blocks: [{ kind: 'step', id: 'check', document: { text: 'What needs my attention today?', references: [], attachments: [] },
          input: [], result: { kind: 'text' } }],
      } } } },
  });

  const diagnose = async () => [
    await servers.inside('systemctl --failed --no-pager; journalctl --no-pager -n 150; tail -n 60 /home/happier/.happier/logs/*'),
    ...await Promise.all((await readdir(scratch.path)).filter(name => /^server\..*\.log$/.test(name))
      .map(async name => `${name}\n${(await readFile(join(scratch.path, name), 'utf8')).slice(-12_000)}`)),
  ].join('\n');
  const answered = async (known: readonly string[]) => {
    let run: Run | undefined;
    await waitFor(async () => {
      run = (await call<{ runs: Run[] }>(`/v3/automations/${automationId}/runs`)).runs.find(candidate => !known.includes(candidate.id));
      return run !== undefined && ['succeeded', 'failed', 'cancelled', 'expired'].includes(run.state);
    }, { timeoutMs: 420_000, intervalMs: 1_000, failFast: true }).catch(async error => {
      throw new Error(`${String(error)}\n${JSON.stringify(run)}\n${await diagnose()}`);
    });
    if (run!.state !== 'succeeded') throw new Error(`${JSON.stringify(run)}\n${await diagnose()}`);
    const { messages } = await call<{ messages: unknown[] }>(`/v1/sessions/${run!.producedSessionId}/messages`);
    expect(JSON.stringify(messages)).toContain('FAKE_CLAUDE_OK_');
    return run!;
  };

  const first = await answered([]);
  const [rented] = [...servers.web.servers.values()];
  // Happier runs as its own user, not as root or as the login the Home used.
  expect(await servers.inside('ps -eo user:32,args | grep "[s]rc/index.ts" | cut -d" " -f1 | sort -u')).toBe('happier');

  await waitFor(() => rented!.power === 'off', { timeoutMs: 240_000, intervalMs: 1_000 });
  await call(`/v3/automations/${automationId}/run-now`, 'POST', undefined, { 'idempotency-key': randomUUID() });
  const second = await answered([first.id]);
  expect(second.claimedByMachineId).toBe(first.claimedByMachineId);
  expect(servers.web.creates()).toBe(1);
}, 1_500_000);
