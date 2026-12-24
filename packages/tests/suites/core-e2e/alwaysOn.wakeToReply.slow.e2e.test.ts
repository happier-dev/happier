import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { homeDomainActionTransportV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { createManagedMachinePresetPreparationBindingV1 } from '@happier-dev/cli-common/machines/managed/presetPreparation';
import { CONTRIBUTION, reference } from '../../../plugins/machine-e2b/src/machine/schemas';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createTestAuth } from '../../src/testkit/auth';
import { createTempDirHandle } from '../../src/testkit/fs/tempDir';
import { startHttpRequestRecordingProxy } from '../../src/testkit/httpRequestRecordingProxy';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { PREPARED_CLI_PATH, PREPARED_TEMPLATE_ID, startSandboxProviderStandIn } from '../../src/testkit/sandboxProvider';
import { waitFor } from '../../src/testkit/timing';
import { createEphemeralTlsServerFixture } from '../../src/testkit/tls/ephemeralTlsServerFixture.mjs';

type Run = Readonly<{ id: string; state: string; producedSessionId?: string | null; claimedByMachineId?: string | null; errorCode?: string | null }>;

// One Home serves every journey. Building it is this file's preparation, not part of what a person waits for.
let scratch: Awaited<ReturnType<typeof createTempDirHandle>>;
let provider: Awaited<ReturnType<typeof startSandboxProviderStandIn>>;
let server: Awaited<ReturnType<typeof startServerLight>>;
const cleanups: Array<() => unknown> = [];
beforeAll(async () => {
  scratch = await createTempDirHandle({ prefix: 'always-on-' });
  cleanups.push(() => scratch.cleanup());
  // A cloud computer reaches the Home over HTTPS, never over the Home's own loopback.
  const host = Object.values(networkInterfaces()).flat().find(address => address?.family === 'IPv4' && !address.internal)?.address;
  if (!host) throw new Error('This journey needs a non-loopback IPv4 interface');
  const tls = await createEphemeralTlsServerFixture({ additionalIpAddresses: [host] });
  cleanups.push(() => tls.cleanup());
  provider = await startSandboxProviderStandIn(join(scratch.path, 'sandboxes'),
    { NODE_EXTRA_CA_CERTS: tls.caCertificatePath, CURL_CA_BUNDLE: tls.caCertificatePath });
  cleanups.push(() => provider.dispose());
  const port = await reserveAvailablePort();
  const ingress = await startHttpRequestRecordingProxy({ targetBaseUrl: `http://127.0.0.1:${port}`, listenHost: host,
    tls: { key: await readFile(tls.privateKeyPath), cert: await readFile(tls.leafCertificatePath) } });
  cleanups.push(() => ingress.stop());
  const homeUrl = ingress.baseUrl;
  server = await startServerLight({ testDir: scratch.path, dbProvider: 'sqlite', port, extraEnv: {
    HAPPIER_CANONICAL_SERVER_URL: homeUrl, HAPPIER_PUBLIC_SERVER_URL: homeUrl,
    HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
    // The Home also reads its own package at its public address.
    NODE_EXTRA_CA_CERTS: tls.caCertificatePath,
    ...provider.env,
  } });
  cleanups.push(() => server.stop());
}, 2_700_000);
afterAll(async () => { for (const cleanup of cleanups.reverse()) await cleanup(); }, 120_000);

it.each(['a prepared template', 'an ordinary template', 'an ordinary template with its own setup script'] as const)('brings back the Agent\'s answer from a plain Account\'s new cloud computer made from %s', async template => {
  const prepared = template === 'a prepared template';
  const ownSetup = template === 'an ordinary template with its own setup script';
  const setupMarker = join(scratch.path, 'own-setup');
  const createdBefore = provider.created.length;

  const person = await createTestAuth(server.baseUrl, { allowPlain: true });
  const stranger = await createTestAuth(server.baseUrl, { allowPlain: true });
  const accountId = readAccountIdFromToken(person.token)!;
  const send = (token: string, path: string, method: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(server.baseUrl + path, { method, headers: { authorization: `Bearer ${token}`, ...headers,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const call = async <T>(path: string, method = 'GET', body?: unknown, headers?: Record<string, string>): Promise<T> => {
    const response = await send(person.token, path, method, body, headers);
    const text = await response.text();
    expect(response.status, `${method} ${path}: ${text.slice(0, 2_000)}`).toBe(200);
    return JSON.parse(text) as T;
  };

  expect(await call('/v1/account/encryption')).toMatchObject({ mode: 'plain' });
  const { homeConnectionDescriptor } = await call<{ homeConnectionDescriptor: { homeServerIdentityId: string } }>('/v1/features/authenticated');
  const homeId = homeConnectionDescriptor.homeServerIdentityId;
  const termsAcceptance = { version: HAPPIER_CLOUD_TERMS_VERSION };

  const resourceId = randomUUID();
  const secret = await call<{ revision: number }>(homeDomainActionTransportV1('secrets.shared.create').path, 'POST', {
    resourceId, displayName: 'Cloud computers', kind: 'token', encryptionMode: 'plain', termsAcceptance,
    storedContent: { t: 'plain', v: { v: 1, name: 'Cloud computers', kind: 'token', value: 'e2b_stand_in',
      hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_machine_wake' }] } },
  });
  const presetId = randomUUID();
  const launch = { name: 'My cloud computer', provider: CONTRIBUTION, schemaVersion: 1, choices: { templateId: 'stand-in', timeoutSeconds: 300 } };
  expect(await call('/v1/machines/presets/create', 'POST', {
    homeId, id: presetId, owner: { kind: 'account', accountId }, contentEncryptionMode: 'plain',
    retention: { kind: 'unused', afterMs: 60_000, effect: 'stop' }, recipients: [],
    content: { t: 'plain', v: { v: 1, name: 'My cloud computer', hostedProviderSecretRef: { resourceId, resourceRevision: secret.revision },
      launch,
      ...(ownSetup ? { setup: { scripts: [{ body: `printf 'ran\\n' >> '${setupMarker}'`, affects: 'none' }] } } : {}),
      // What "Prepare ahead" saved from the person's own computer.
      ...(prepared ? { preparation: { enabled: true }, prepared: { operationId: randomUUID(), status: 'ready', cliBinaryPath: PREPARED_CLI_PATH,
        binding: createManagedMachinePresetPreparationBindingV1({ content: { launch }, cliIdentity: provider.cliIdentity,
          machineId: randomUUID(), credentialConfigurations: [] }),
        artifact: reference({ name: PREPARED_TEMPLATE_ID, templateId: PREPARED_TEMPLATE_ID, buildId: 'build-one',
          launch: { ...launch.choices, templateId: PREPARED_TEMPLATE_ID } }) } } : {}) } },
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

  const diagnose = async () => {
    const logs = await Promise.all(provider.homes().map(async home => {
      const names = await readdir(join(home, 'logs')).catch(() => []);
      return Promise.all(names.map(async name => {
        const log = await readFile(join(home, 'logs', name), 'utf8');
        const problems = log.split('\n').filter(line => /\[(WARN|ERROR)\]|\[PLUGIN|[Pp]lugin runtime/.test(line));
        return `${name}\n${problems.join('\n').slice(0, 12_000)}\n…\n${log.slice(-6_000)}`;
      }));
    }));
    const serverLogs = await Promise.all((await readdir(scratch.path)).filter(name => /^server\..*\.log$/.test(name))
      .map(async name => `${name}\n${(await readFile(join(scratch.path, name), 'utf8')).slice(-12_000)}`));
    return [JSON.stringify(provider.commands, null, 1), ...logs.flat(), ...serverLogs].join('\n');
  };
  const finishedRun = async (known: readonly string[]) => {
    let run: Run | undefined;
    await waitFor(async () => {
      const listed = await call<{ runs: Run[] }>(`/v3/automations/${automationId}/runs`);
      run = listed.runs.find(candidate => !known.includes(candidate.id));
      return run !== undefined && ['succeeded', 'failed', 'cancelled', 'expired'].includes(run.state);
      // A new computer starts the CLI from source, which takes minutes on a busy worker.
    }, { timeoutMs: 600_000, intervalMs: 1_000, failFast: true }).catch(async error => {
      throw new Error(`${String(error)}\n${JSON.stringify(run)}\n${await diagnose()}`);
    });
    if (run!.state !== 'succeeded') throw new Error(`${JSON.stringify(run)}\n${await diagnose()}`);
    return run!;
  };
  const expectAnswer = async (run: Run) => {
    const { messages } = await call<{ messages: unknown[] }>(`/v1/sessions/${run.producedSessionId}/messages`);
    expect(JSON.stringify(messages)).toContain('FAKE_CLAUDE_OK_');
    expect([403, 404]).toContain((await send(stranger.token, `/v2/sessions/${run.producedSessionId}`, 'GET')).status);
  };

  const first = await finishedRun([]);
  await expectAnswer(first);
  expect(provider.created).toHaveLength(createdBefore + 1);
  // Nobody pressed Install: the new computer had no Agent, and the Run added the one the person chose.
  expect(await readdir(join(provider.homes().at(-1)!, '..', '.local', 'bin'))).toContain('claude');
  if (ownSetup) expect(await readFile(setupMarker, 'utf8')).toBe('ran\n');
  if (!prepared && !ownSetup) return;
  // It pauses when quiet and the same computer answers again.
  await waitFor(() => provider.states().every(state => state === 'paused'), { timeoutMs: 180_000, intervalMs: 1_000 });
  await call(`/v3/automations/${automationId}/run-now`, 'POST', undefined, { 'idempotency-key': randomUUID() });
  const second = await finishedRun([first.id]);
  await expectAnswer(second);

  expect(second.claimedByMachineId).toBe(first.claimedByMachineId);
  if (ownSetup) expect(await readFile(setupMarker, 'utf8')).toBe('ran\n');
  expect(provider.created).toHaveLength(createdBefore + 1);
}, 1_500_000);
