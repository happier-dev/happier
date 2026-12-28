import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { Console } from 'node:console';
import { randomBytes } from 'node:crypto';
import { sealTerminalProvisioningV3TokenOnlyPayload } from '@happier-dev/protocol/crypto/terminalProvisioningV2';
import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { captureStderr, captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { createIrohNodeNativeModule } from '@happier-dev/iroh-native/node';
import { existsSync, readFileSync } from 'node:fs';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
// Collect the real graph before test lifetimes, as the adjacent enrollment suite does.
import './remoteTerminalEnrollment';
import '@/cli/commands/auth/enrollRemote';
import '@happier-dev/cli-common/systemTasks';

const nativeBoundary = vi.hoisted(() => ({ addon: null as unknown }));
// Substitute only loading the OS addon. The real loader/ABI parser, session,
// carrier policy, enrollment, CLI dispatch and controller failure reader run.
vi.mock('node:module', async importOriginal => {
  const actual = await importOriginal<typeof import('node:module')>();
  return { ...actual, createRequire: (url: string | URL) => new Proxy(actual.createRequire(url), {
    apply(target, thisArg, args: unknown[]) {
      if (nativeBoundary.addon && typeof args[0] === 'string' && args[0].endsWith('.node')) return nativeBoundary.addon;
      return Reflect.apply(target, thisArg, args);
    },
  }) };
});
vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, existsSync: (path: import('node:fs').PathLike) => nativeBoundary.addon
    && String(path).endsWith('.node') ? true : actual.existsSync(path) };
});

type Addon = Parameters<typeof createIrohNodeNativeModule>[0];
function addonFailure(code: string): Addon {
  const unexpected = async (): Promise<never> => { throw new Error('Unexpected OS addon call'); };
  return {
    getAvailability: () => ({ available: true, os: 'fixture', arch: 'fixture', engine: 'fixture', surface: [] }),
    createEndpoint: vi.fn(async () => JSON.stringify({ ok: true, result: { endpointHandle: 'helper',
      endpointId: 'b'.repeat(64), relayPolicy: 'automatic', relayMode: 'disabled',
      capProfile: 'homeInteractive', relayUrls: [] } })),
    ensureHomeTunnel: vi.fn(async () => JSON.stringify({ ok: false, error: { code, message: 'private-native-detail' } })),
    shutdownEndpoint: vi.fn(async () => JSON.stringify({ ok: true, result: null })),
    startHomeAcceptor: unexpected, stopHomeAcceptor: unexpected, releaseHomeTunnel: unexpected,
    getEndpointStatus: unexpected, getTunnelStatus: unexpected, startMachineAcceptor: unexpected,
    stopMachineAcceptor: unexpected, getMachineAcceptorStatus: unexpected, startMachineTunnel: unexpected,
    startMachineHttpTunnel: unexpected, stopMachineTunnel: unexpected, getMachineTunnelStatus: unexpected,
  };
}

const origin = 'http://happier-agent-qa-l12-c.localhost:3039';
const descriptor = { v: 1 as const, homeServerIdentityId: 'srv_home_runtime', canonicalServerUrl: origin,
  revision: 1, endpoints: [{ kind: 'https' as const, url: origin }, { kind: 'iroh' as const, endpointId: 'a'.repeat(64) }] };

describe('remote enrollment carrier composition', () => {
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_HOME_CARRIER_POLICY']);
  afterEach(() => { nativeBoundary.addon = null; env.restore(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.resetModules(); });

  it.each([
    { publicDescriptor: true, identityMatches: true, path: 'unreachable' },
    { publicDescriptor: false, identityMatches: true, path: 'unreachable' },
    { publicDescriptor: false, identityMatches: false, path: 'unreachable' },
    { publicDescriptor: false, identityMatches: true, path: 'relay' },
  ] as const)('verifies first contact before pairing (public descriptor=$publicDescriptor, identity matches=$identityMatches, native=$path)', async ({ publicDescriptor, identityMatches, path }) => {
    await withTempDir('happier-enrollment-fallback-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: origin, HAPPIER_HOME_CARRIER_POLICY: 'automatic' });
      vi.resetModules();
      const selectedDescriptor = path === 'relay' ? { ...descriptor, endpoints: [descriptor.endpoints[0]!,
        { kind: 'iroh' as const, endpointId: 'a'.repeat(64), relayUrls: ['https://relay.example.test/'] }] } : descriptor;
      const addon: Addon = { ...addonFailure('home_unreachable'), ...(path === 'relay' ? {
        ensureHomeTunnel: vi.fn(async () => JSON.stringify({ ok: true, result: {
          tunnelId: 'home-tunnel', endpointHandle: 'helper', homeServerIdentityId: descriptor.homeServerIdentityId,
          homeEndpointId: 'a'.repeat(64), runtimeOrigin: 'http://127.0.0.1:48123',
          observedPath: 'relay', carrier: 'iroh', startedAtMs: 1,
        } })),
        releaseHomeTunnel: vi.fn(async () => JSON.stringify({ ok: true, result: null })),
      } : {}) };
      nativeBoundary.addon = addon;
      const fetchBoundary = vi.fn<typeof fetch>(async () => Response.json({ features: {},
        capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: identityMatches ? descriptor.homeServerIdentityId : 'srv_other_home' } },
        ...(publicDescriptor ? { homeConnectionDescriptor: descriptor } : {}) }));
      vi.stubGlobal('fetch', fetchBoundary);
      const { default: axios, AxiosHeaders } = await import('axios');
      const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { state: 'requested', expiresAt: Date.now() + 240_000 },
        status: 200, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } });
      const { resolveHomeTargetFromDescriptor } = await import('@happier-dev/cli-common/homeTarget');
      const { runRemoteTerminalEnrollment } = await import('./remoteTerminalEnrollment');
      const { normalizeServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
      let paired = false;
      const enrollment = runRemoteTerminalEnrollment({ target: resolveHomeTargetFromDescriptor({ descriptor: selectedDescriptor, authority: 'trusted_enrollment' }),
        timeoutMs: 5000, onPairingRequest(request) {
          expect(request.homeServerIdentityId).toBe(descriptor.homeServerIdentityId);
          paired = true;
          throw new Error('pairing-reached');
        },
      });
      if (identityMatches) await expect(enrollment).rejects.toThrow('pairing-reached');
      else await expect(enrollment).rejects.toMatchObject({ code: 'AUTH_ENROLL_REMOTE_CARRIER_UNAVAILABLE',
        carrierFailure: { attemptedCarrier: 'https', reason: 'identity_mismatch',
          irohAttempt: { outcome: 'unavailable', reason: 'home_unreachable' } } });
      expect(paired).toBe(identityMatches);
      expect(fetchBoundary).toHaveBeenCalledTimes(1);
      expect(post).toHaveBeenCalledTimes(identityMatches ? 1 : 0);
      if (identityMatches) expect(String(post.mock.calls[0]?.[0])).toBe(`${path === 'relay' ? 'http://127.0.0.1:48123' : normalizeServerHttpBaseUrl(origin)}/v1/auth/request`);
      expect(addon.ensureHomeTunnel).toHaveBeenCalledOnce();
      expect(addon.shutdownEndpoint).toHaveBeenCalledOnce();
    });
  });

  it.each([
    { phase: 'enroll-remote', approved: true },
    { phase: 'enroll-remote', approved: false },
    { phase: 'wait', approved: true },
    { phase: 'wait', approved: false },
    { phase: 'request', approved: true },
  ] as const)('reports shutdown failure beside the $phase outcome (approved=$approved)', async ({ phase, approved }) => {
    await withTempDir('happier-enrollment-shutdown-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: origin, HAPPIER_HOME_CARRIER_POLICY: 'automatic' });
      vi.resetModules();
      const nativeError = 'private-native-shutdown-detail';
      let failShutdown = phase !== 'wait';
      nativeBoundary.addon = {
        ...addonFailure('home_unreachable'),
        ensureHomeTunnel: vi.fn(async () => JSON.stringify({ ok: true, result: {
          tunnelId: 'home-tunnel', endpointHandle: 'helper', homeServerIdentityId: descriptor.homeServerIdentityId,
          homeEndpointId: 'a'.repeat(64), runtimeOrigin: 'http://127.0.0.1:48123',
          observedPath: 'relay', carrier: 'iroh', startedAtMs: 1,
        } })),
        releaseHomeTunnel: vi.fn(async () => JSON.stringify({ ok: true, result: null })),
        shutdownEndpoint: vi.fn(async () => JSON.stringify(failShutdown
          ? { ok: false, error: { code: 'internal_error', message: nativeError } }
          : { ok: true, result: null })),
      } satisfies Addon;
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ features: {},
        capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: descriptor.homeServerIdentityId } },
        homeConnectionDescriptor: descriptor,
      })));

      const { default: axios, AxiosHeaders } = await import('axios');
      const httpResult = (data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } });
      const token = `header.${Buffer.from(JSON.stringify({ sub: 'account', session: 'terminal-enrollment' })).toString('base64url')}.signature`;
      let response = '';
      let registeredRow: Record<string, unknown> | undefined;
      const expiresAt = Date.now() + 240_000;
      vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (String(url).endsWith(ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1)) {
          return httpResult(createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
        }
        if (String(url).includes('/v1/machines/')) {
          if (registeredRow) return httpResult({ machine: registeredRow });
          throw new axios.AxiosError('Absent Machine', 'ERR_BAD_REQUEST', undefined, undefined, {
            ...httpResult({}), status: 404,
          });
        }
        if (String(url).endsWith('/v1/account/encryption')) return httpResult({ mode: 'plain', updatedAt: 1 });
        if (String(url).endsWith('/v1/auth/request/status')) {
          return httpResult(approved ? { status: 'authorized' } : { status: 'not_found', declined: true });
        }
        throw new Error(`Unexpected Home GET: ${url}`);
      });
      vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
        if (String(url).endsWith('/v1/auth/request/claim')) {
          return httpResult({ state: 'authorized', token, response, serverIdentityId: descriptor.homeServerIdentityId });
        }
        if (String(url).endsWith('/v1/machines') && body && typeof body === 'object' && 'id' in body) {
          registeredRow = { ...body, id: body.id, metadataVersion: 0, daemonState: null, daemonStateVersion: 0, storageMode: 'plain' };
          return httpResult({ machine: registeredRow });
        }
        if (String(url).endsWith('/v1/auth/request')) return httpResult({ state: 'requested', expiresAt });
        throw new Error(`Unexpected Home POST: ${url}`);
      });
      function approve(request: {
        publicKey: string;
        pairing: { secretB64Url: string; createdAtMs: number; expiresAtMs: number };
      }) {
        response = Buffer.from(sealTerminalProvisioningV3TokenOnlyPayload({
          terminalEphemeralPublicKey: Buffer.from(request.publicKey, 'base64'),
          pairingSecret: Buffer.from(request.pairing.secretB64Url, 'base64url'),
          createdAtMs: request.pairing.createdAtMs,
          expiresAtMs: request.pairing.expiresAtMs,
          randomBytes: length => new Uint8Array(randomBytes(length)),
        })).toString('base64');
      }
      const { handleAuthCliCommand } = await import('@/cli/commands/auth');
      const homeTargetInput = { kind: 'descriptor', descriptor, authority: 'trusted_enrollment' } as const;
      let input = JSON.stringify(homeTargetInput);
      vi.spyOn(process.stdin, Symbol.asyncIterator).mockImplementation(async function* () {
        yield Buffer.from(input);
      });
      const exit = new Error('test_exit');
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw exit; });
      const stderr = captureStderr();
      // Vitest intercepts console output. Route it back to the captured process streams.
      const processConsole = new Console(process.stdout, process.stderr);
      const consoleError = vi.spyOn(console, 'error').mockImplementation(processConsole.error.bind(processConsole));
      try {
        if (phase === 'enroll-remote') {
          const { runRemoteHomeEnrollmentFlow, createHappierJsonExecutorFromTextRunner } = await import('@happier-dev/cli-common/systemTasks');
          const executor = createHappierJsonExecutorFromTextRunner(async (args, options) => {
            input = options?.input ?? '';
            let stdout = '';
            const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk, encodingOrCallback, callback) => {
              stdout += String(chunk);
              options?.onStdoutChunk?.(String(chunk));
              (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.();
              return true;
            });
            try {
              await handleAuthCliCommand({ args: [...args], rawArgv: [], terminalRuntime: null, signal: options?.signal });
            } catch (error) {
              if (error !== exit) throw error;
            } finally {
              write.mockRestore();
            }
            if (!approved) {
              const [, refusal] = stdout.trim().split('\n').map(line => JSON.parse(line) as unknown);
              expect(refusal).toMatchObject({ ok: false, error: { code: 'AUTH_ENROLL_REMOTE_REQUEST_EXPIRED' } });
              expect(exitSpy.mock.calls).toEqual([[1]]);
            } else if (exitSpy.mock.calls.length > 0) {
              expect(registeredRow?.id, 'Machine was registered before the guest exited').toEqual(expect.any(String));
            }
            return { status: Number(exitSpy.mock.calls[0]?.[0] ?? 0), stdout, stderr: stderr.text() };
          });
          const enrollment = runRemoteHomeEnrollmentFlow({
            executor, homeTargetInput, approvePairingRequest: async request => { if (approved) approve(request); },
          });
          if (approved) await expect(enrollment).resolves.toMatchObject({ success: true, encryptionType: 'tokenOnly' });
          else await expect(enrollment).rejects.toMatchObject({ code: 'remote_command_failed' });
        } else {
          const requestOutput = captureStdoutJsonOutput<Parameters<typeof approve>[0]>();
          let request: Parameters<typeof approve>[0];
          try {
            await handleAuthCliCommand({
              args: ['auth', 'request', '--remote-enrollment', '--home-target-stdin', '--json'],
              rawArgv: [], terminalRuntime: null,
            });
            request = requestOutput.json();
            expect(request).toMatchObject({ kind: 'remote_home_enrollment_pairing_request' });
          } finally {
            requestOutput.restore();
          }
          if (phase === 'wait') {
            if (approved) approve(request);
            failShutdown = true;
            const output = captureStdoutJsonOutput();
            try {
              const completion = handleAuthCliCommand({
                args: ['auth', 'wait', '--public-key', request.publicKey, '--json'],
                rawArgv: [], terminalRuntime: null,
              });
              if (approved) {
                await expect(completion).resolves.toBeUndefined();
                expect(output.json()).toMatchObject({ success: true, machineId: registeredRow?.id, encryptionType: 'tokenOnly' });
              } else {
                await expect(completion).rejects.toBe(exit);
                expect(exitSpy.mock.calls).toEqual([[1]]);
                expect(output.json()).toMatchObject({ ok: false, error: { code: 'AUTH_REQUEST_DECLINED' } });
              }
            } finally {
              output.restore();
            }
          }
        }
        if (approved) expect(exitSpy).not.toHaveBeenCalled();
        if (approved && phase !== 'request') {
          expect(registeredRow?.id).toEqual(expect.any(String));
          const { configuration } = await import('@/configuration');
          const { readStoredCredentialsForServerId } = await import('@/persistence');
          expect(await readStoredCredentialsForServerId(configuration.activeServerId)).toMatchObject({ token });
        }
        expect(stderr.text().match(/Failed to release the Home connection/g)).toHaveLength(1);
        expect(stderr.text()).not.toContain(nativeError);
      } finally {
        consoleError.mockRestore();
        stderr.restore();
      }
    });
  });

  it.each(['acquisition', 'fallback', 'iroh'] as const)('preserves the failed carrier through the actual guest CLI and controller without re-polling (%s)', async carrier => {
    await withTempDir('happier-enrollment-carrier-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: origin, HAPPIER_HOME_CARRIER_POLICY: 'automatic' });
      vi.resetModules();
      const addon: Addon = { ...addonFailure(carrier === 'acquisition' ? 'identity_mismatch' : 'home_unreachable'),
        ...(carrier === 'iroh' ? {
          ensureHomeTunnel: vi.fn(async () => JSON.stringify({ ok: true, result: {
            tunnelId: 'home-tunnel', endpointHandle: 'helper', homeServerIdentityId: descriptor.homeServerIdentityId,
            homeEndpointId: 'a'.repeat(64), runtimeOrigin: 'http://127.0.0.1:48123',
            observedPath: 'relay', carrier: 'iroh', startedAtMs: 1,
          } })),
          releaseHomeTunnel: vi.fn(async () => JSON.stringify({ ok: true, result: null })),
        } : {}),
      };
      nativeBoundary.addon = addon;
      const fetchBoundary = vi.fn<typeof fetch>(async () => { throw new TypeError('private-network-detail'); });
      vi.stubGlobal('fetch', fetchBoundary);
      vi.spyOn(process.stdin, Symbol.asyncIterator).mockImplementation(async function* () {
        yield Buffer.from(JSON.stringify({ kind: 'descriptor', descriptor, authority: 'trusted_enrollment' }));
      });
      const chunks: string[] = [];
      vi.spyOn(process.stdout, 'write').mockImplementation((chunk, encodingOrCallback, callback) => {
        chunks.push(String(chunk)); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true;
      });
      vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('test_exit'); });
      const { handleAuthCliCommand } = await import('@/cli/commands/auth');
      await expect(handleAuthCliCommand({ args: ['auth', 'enroll-remote', '--json-lines', '--home-target-stdin'],
        rawArgv: [], terminalRuntime: null })).rejects.toThrow('test_exit');
      const envelope = JSON.parse(chunks.join(''));
      const code = carrier === 'acquisition' || carrier === 'fallback' ? 'AUTH_ENROLL_REMOTE_CARRIER_UNAVAILABLE' : 'HOME_FEATURES_NETWORK';
      const attemptedCarrier = carrier === 'fallback' ? 'https' : 'iroh';
      const reason = carrier === 'acquisition' ? 'identity_mismatch' : carrier === 'fallback' ? 'unavailable' : 'transport';
      const irohAttempt = carrier === 'fallback'
        ? { outcome: 'unavailable', reason: 'home_unreachable' } : undefined;
      expect(envelope).toMatchObject({ ok: false, error: { code, carrierFailure: { attemptedCarrier, reason,
        ...(irohAttempt ? { irohAttempt } : {}) } } });
      const { logger } = await import('@/ui/logger');
      const log = existsSync(logger.getLogPath()) ? readFileSync(logger.getLogPath(), 'utf8') : '';
      const carrierLog = log.split('\n').filter(line => line.includes('[AUTH ENROLLMENT] Carrier failure')).join('\n');
      expect(carrierLog).toContain(code);
      if (irohAttempt) expect(carrierLog).toContain('home_unreachable');
      expect(carrierLog).not.toMatch(/private-native-detail|private-network-detail|srv_home_runtime|localhost/);
      expect(chunks.join('')).not.toMatch(/private-native-detail|private-network-detail|srv_home_runtime|localhost/);
      const { runRemoteHomeEnrollmentFlow, createHappierJsonExecutorFromTextRunner } = await import('@happier-dev/cli-common/systemTasks');
      const { readRemoteEnrollmentCommandFailure } = await import('@happier-dev/protocol/ssh/commandFailure');
      const { ActionOperationFailureV1Schema } = await import('@happier-dev/protocol/actions/operations/v1');
      const result = await runRemoteHomeEnrollmentFlow({ homeTargetInput: { kind: 'descriptor', descriptor, authority: 'trusted_enrollment' },
        executor: createHappierJsonExecutorFromTextRunner(async (_args, options) => {
          options?.onStdoutChunk?.(chunks.join('')); return { status: 1, stdout: chunks.join(''), stderr: '' };
        }), approvePairingRequest: async () => { throw new Error('Unexpected approval'); },
      }).catch((error: unknown) => error);
      if (!(result instanceof Error) || !('code' in result)) throw result;
      if (carrier === 'fallback') {
        expect(result).toMatchObject({ code: 'home_not_guest_reachable', details: {
          kind: 'managedGuestHome', homeOrigin: origin, carrierFailure: { attemptedCarrier, reason, irohAttempt },
        } });
        expect(result.message).toContain(origin);
        expect(JSON.stringify(result)).not.toMatch(/private-native-detail|private-network-detail|srv_home_runtime|127\.0\.0\.1:48123/);
      } else {
        expect(result).toMatchObject({ code: 'remote_command_failed',
          message: expect.stringContaining(`attemptedCarrier ${attemptedCarrier}; carrierReason ${reason}`) });
        const presented = readRemoteEnrollmentCommandFailure(result.code, result.message);
        expect(presented?.message).toBe(result.message);
        expect(ActionOperationFailureV1Schema.parse({ errorCode: presented?.code, error: presented?.message }).error).toBe(result.message);
      }
      expect(addon.ensureHomeTunnel).toHaveBeenCalledOnce();
      expect(addon.shutdownEndpoint).toHaveBeenCalledOnce();
      expect(fetchBoundary).toHaveBeenCalledTimes(carrier === 'acquisition' ? 0 : 1);
    });
  });
});
