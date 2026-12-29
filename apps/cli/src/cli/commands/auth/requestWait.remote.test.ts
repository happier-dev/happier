import { PassThrough, Readable } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { randomBytes } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sealTerminalProvisioningV3TokenOnlyPayload } from '@happier-dev/protocol/crypto/terminalProvisioningV2';
import { decodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { createHappierJsonExecutorFromTextRunner, runRemoteHomeEnrollmentFlow } from '@happier-dev/cli-common/systemTasks';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { reloadConfiguration } from '@/configuration';
import { handleAuthRequest } from './request';
import { handleAuthWait } from './wait';
import { handleAuthCliCommand } from '../auth';
import { readRemoteEnrollmentCommandFailure } from '@happier-dev/protocol/ssh/commandFailure';

const descriptor = { v: 1 as const, homeServerIdentityId: 'srv_buffered_home', canonicalServerUrl: 'https://home.example.test', revision: 1,
  endpoints: [{ kind: 'https' as const, url: 'https://home.example.test' }] };
const homeTarget = { kind: 'descriptor' as const, descriptor, authority: 'trusted_enrollment' as const };
const managedEnrollment = { homeId: descriptor.homeServerIdentityId, managedId: 'managed-1', requestId: 'request-1', expectedIntentRevision: 1,
  controller: { machineId: 'controller', installationId: 'installation' },
  resource: { contributionRef: { pluginId: 'test.provisioner', localId: 'vm' }, schemaVersion: 1, value: { nativeId: 'retained-1' } } };
const deploymentAppEnrollment = { source: 'deploymentApp' as const, homeId: descriptor.homeServerIdentityId,
  environmentId: 'environment-collector', deploymentId: 'deployment-collector', actionOperationId: 'operation-collector',
  controller: { machineId: 'controller', installationId: 'installation' } };
const deploymentAppBinding = { serviceName: 'private-collector-service', port: 4318 };

describe('buffered normal auth request/wait', () => {
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
  afterEach(() => { env.restore(); reloadConfiguration(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it.each([false, true])('cancels a pending buffered request stdin read (managed: %s)', async managed => {
    const input = new PassThrough();
    const caller = new AbortController();
    input.write('{');
    const outcome = handleAuthRequest([
      '--json', '--remote-enrollment', '--home-target-stdin', ...(managed ? ['--managed-enrollment-stdin'] : []),
    ], caller.signal, input).then(
      () => 'completed',
      (error: unknown) => error,
    );
    try {
      await vi.waitFor(() => expect(input.readableLength).toBe(0));
      caller.abort();
      await expect(Promise.race([outcome, setImmediate('still reading stdin')])).resolves.toMatchObject({ name: 'AbortError' });
    } finally {
      input.destroy();
      await outcome;
    }
  });

  it.each([
    ...(['current', 'retired', 'limit', 'invalid-response', 'expired', 'invalid-status', 'denied', 'transport'] as const)
      .map(admission => ({ admission, enrollment: managedEnrollment, source: 'managed' })),
    { admission: 'current' as const, enrollment: deploymentAppEnrollment, source: 'deploymentApp' },
  ])('retains the $source tuple privately and saves the Account bearer only for a $admission normal registration', async ({ admission, enrollment }) => {
    await withTempDir('happier-buffered-auth-', async (homeDir) => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
      reloadConfiguration();
      const outputs: string[] = [];
      // Process pipes and HTTP are genuine system boundaries. All auth,
      // profile, pending-state, crypto and registration logic remains real.
      const writePipe: typeof process.stdout.write = (chunk: string | Uint8Array,
        encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => {
        outputs.push(String(chunk));
        const done = typeof encodingOrCallback === 'function' ? encodingOrCallback : callback;
        done?.();
        return true;
      };
      vi.spyOn(process.stdout, 'write').mockImplementation(writePipe);
      let publicFeatureReads = 0;
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async url => {
        if (String(url).endsWith('/v1/features')) publicFeatureReads += 1;
        return new Response(JSON.stringify({ features: {},
          capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: descriptor.homeServerIdentityId } },
          ...(String(url).endsWith('/v1/features/authenticated') ? { homeConnectionDescriptor: descriptor } : {}),
        }), { status: 200 });
      }));
      let response = '';
      let statusReads = 0;
      let registration: unknown;
      let installationCandidate: unknown;
      const httpResult = (data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } });
      vi.spyOn(axios, 'get').mockImplementation(async (url) => {
        if (String(url).endsWith('/v1/auth/request/status')) {
          if (admission === 'invalid-status' && ++statusReads > 1) throw new AxiosError('unexpected status was polled again', 'UNEXPECTED_STATUS_REPOLLED');
          if (admission === 'denied') throw new AxiosError('private-denial', 'ERR_BAD_REQUEST', undefined, undefined, { ...httpResult({}), status: 403 });
          if (admission === 'transport') throw new AxiosError('private-transport', 'ECONNREFUSED');
          return httpResult({ status: admission === 'invalid-status' ? 'unexpected' : 'authorized' });
        }
        if (String(url).includes('/encryption')) return httpResult({ mode: 'plain', updatedAt: 0 });
        throw new AxiosError('not found', 'ERR_BAD_REQUEST', undefined, undefined, { ...httpResult({}), status: 404 });
      });
      vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        if (String(url).endsWith('/v1/auth/request')) installationCandidate = (body as { installationBindingCandidate?: unknown }).installationBindingCandidate;
        if (String(url).endsWith('/claim')) return httpResult({ state: 'authorized', serverIdentityId: descriptor.homeServerIdentityId,
          token: 'full-account-bearer', response });
        if (String(url).endsWith('/v1/machines')) {
          registration = body;
          if (admission === 'current') {
            if (!body || typeof body !== 'object') throw new Error('Missing normal registration input');
            const input = body as Record<string, unknown>;
            return httpResult({ machine: { id: input.id, metadata: input.metadata, dataEncryptionKey: input.dataEncryptionKey,
              metadataVersion: 0, daemonState: null, daemonStateVersion: 0, storageMode: 'plain' } });
          }
          if (admission === 'limit') throw new AxiosError('no place left', 'ERR_BAD_REQUEST', undefined, undefined,
            { ...httpResult({ error: 'registered_persistent_machines_limit', limit: 15, current: 15 }), status: 403 });
          throw new AxiosError('retired managed row', 'ERR_BAD_REQUEST', undefined, undefined,
            { ...httpResult({ error: 'invalid-params', reason: 'managed_intent_changed' }), status: 409 });
        }
        return httpResult({});
      });
      await handleAuthRequest(['--json', '--remote-enrollment', '--home-target-stdin', '--managed-enrollment-stdin',
        '--server-url', descriptor.canonicalServerUrl, '--no-persist'], undefined,
        Readable.from([JSON.stringify({ homeTarget, managedEnrollment: enrollment,
          ...(admission === 'current' ? { machineDisplayName: 'Managed design box' } : {}),
          ...('source' in enrollment ? { deploymentAppBinding } : {}),
        })]));
      const request = JSON.parse(outputs[0]!) as { machineId: string; installationId: string; publicKey: string; remoteProfileId: string; pairing: { secretB64Url: string; createdAtMs: number; expiresAtMs: number } };
      expect(JSON.parse(outputs[0]!)).toMatchObject({ kind: 'remote_home_enrollment_pairing_request', homeServerIdentityId: descriptor.homeServerIdentityId });
      const pending = (await readdir(homeDir, { recursive: true })).find((path) => /auth[\\/]pending[\\/].*\.json$/u.test(path));
      expect(pending).toBeDefined();
      expect(JSON.parse(await readFile(join(homeDir, pending!), 'utf8'))).toMatchObject({ managedEnrollment: enrollment, serverIdentityId: descriptor.homeServerIdentityId });
      if ('source' in enrollment) expect(JSON.parse(await readFile(join(homeDir, pending!), 'utf8'))).toMatchObject({ deploymentAppBinding });
      expect(outputs[0]).not.toContain(deploymentAppBinding.serviceName);
      expect(outputs[0]).not.toContain('claimSecret');
      expect(outputs[0]).not.toContain('managedId' in enrollment ? enrollment.managedId : enrollment.deploymentId);
      expect(installationCandidate).toMatchObject({ machineId: request.machineId, installationId: request.installationId });
      expect(request.machineId).toEqual(expect.any(String));
      expect(request.installationId).toEqual(expect.any(String));
      expect(publicFeatureReads).toBe(1);
      response = Buffer.from(sealTerminalProvisioningV3TokenOnlyPayload({
        terminalEphemeralPublicKey: Buffer.from(request.publicKey, 'base64'),
        pairingSecret: Buffer.from(request.pairing.secretB64Url, 'base64url'),
        createdAtMs: request.pairing.createdAtMs, expiresAtMs: request.pairing.expiresAtMs,
        randomBytes: (length) => new Uint8Array(randomBytes(length)),
      })).toString('base64');
      if (admission === 'invalid-response') {
        response = Buffer.from([0]).toString('base64');
        // The process-exit boundary must not swallow a typed auth refusal.
        vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process_exit'); });
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
      }
      // A second guest process does not inherit the first process's ephemeral
      // Home selection. Only the non-secret returned profile identifies its
      // incumbent profile-scoped pending state.
      env.patch({ HAPPIER_SERVER_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      reloadConfiguration();
      if (admission === 'expired') vi.spyOn(Date, 'now').mockReturnValue(request.pairing.expiresAtMs + 1);
      const waitArgs = ['--json', '--remote-enrollment', '--server', request.remoteProfileId, '--no-persist', '--public-key', request.publicKey];
      if (admission === 'retired' || admission === 'limit') vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process_exit'); });
      const wait = admission === 'retired' || admission === 'limit'
        ? handleAuthCliCommand({ args: ['auth', 'wait', ...waitArgs], rawArgv: [], terminalRuntime: null })
        : handleAuthWait(waitArgs);
      if (admission === 'current') {
        await wait;
        expect(JSON.parse(outputs.at(-1)!)).toMatchObject({ kind: 'remote_home_enrollment_result', homeServerIdentityId: descriptor.homeServerIdentityId,
          encryptionType: 'tokenOnly', remoteProfileId: request.remoteProfileId, machineId: expect.any(String) });
        // Feed the real finite command producers into the exact strict host consumer.
        const completion = outputs.at(-1)!;
        const consumed = await runRemoteHomeEnrollmentFlow({
          executor: createHappierJsonExecutorFromTextRunner(async (args) => ({ status: 0, stderr: '',
            stdout: args[1] === 'request' ? outputs[0]! : completion })),
          processIO: 'buffered', homeTargetInput: homeTarget, managedEnrollment: enrollment,
          approvePairingRequest: async () => {},
        });
        expect(consumed).toMatchObject({ machineId: JSON.parse(completion).machineId, remoteProfileId: request.remoteProfileId,
          homeServerIdentityId: descriptor.homeServerIdentityId });
      } else if (admission === 'invalid-response') {
        await expect(wait).rejects.toMatchObject({ code: 'AUTH_PAIRING_V3_REQUIRED' });
      } else if (admission === 'expired' || admission === 'invalid-status' || admission === 'denied' || admission === 'transport') {
        await expect(wait).rejects.toMatchObject({ code: { expired: 'AUTH_REQUEST_EXPIRED', 'invalid-status': 'AUTH_RESPONSE_INVALID',
          denied: 'ERR_BAD_REQUEST', transport: 'ECONNREFUSED' }[admission] });
      } else {
        await expect(wait).rejects.toThrow('process_exit');
        const failure: unknown = await runRemoteHomeEnrollmentFlow({
          executor: createHappierJsonExecutorFromTextRunner(async args => ({ status: args[1] === 'request' ? 0 : 1,
            stdout: args[1] === 'request' ? outputs[0]! : outputs.at(-1)!, stderr: '' })),
          processIO: 'buffered', homeTargetInput: homeTarget, managedEnrollment: enrollment, approvePairingRequest: async () => {},
        }).catch((error: unknown) => error);
        if (!(failure instanceof Error) || !('code' in failure)) throw failure;
        expect(readRemoteEnrollmentCommandFailure(failure.code, failure.message)?.message)
          .toContain(admission === 'limit' ? 'code registered_persistent_machines_limit' : 'HTTP 409');
        if (admission === 'limit') {
          // The App reads the refusal from the typed cause; the computer being connected reads its sentence.
          expect(failure).toMatchObject({ details: { nativeCause: { failureCause: { nativeErrorCode: 'registered_persistent_machines_limit' } } } });
          expect(JSON.parse(outputs.at(-1)!).error).toMatchObject({ code: 'registered_persistent_machines_limit',
            message: expect.stringContaining('15') });
        }
        expect(outputs.at(-1)).not.toContain('retired managed row');
      }
      if (admission !== 'current' && admission !== 'retired' && admission !== 'limit') expect(registration).toBeUndefined();
      else expect(registration).toMatchObject({ managedEnrollment: enrollment });
      if (admission === 'current') {
        if (!registration || typeof registration !== 'object' || !('metadata' in registration)
          || typeof registration.metadata !== 'string') throw new Error('Expected published Machine metadata');
        expect(decodePlainMachineStoredContent(registration.metadata)).toMatchObject({ displayName: 'Managed design box',
          ...('source' in enrollment ? { deploymentApp: deploymentAppBinding } : {}) });
      }
      expect((await readdir(homeDir, { recursive: true })).some((path) => /(?:^|[\\/])access\.key$/u.test(path))).toBe(admission === 'current');
      expect(publicFeatureReads).toBe(2);
      expect(outputs.join('')).not.toContain('full-account-bearer');
    });
  });
});
