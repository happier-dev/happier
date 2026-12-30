import { PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/auth/remoteTerminalEnrollment', () => ({ runRemoteTerminalEnrollment: vi.fn() }));
vi.mock('@/cli/output/jsonEnvelope', () => ({ writeJsonStdout: vi.fn() }));
vi.mock('@/server/homeTarget', () => ({ resolveCliHomeTarget: vi.fn() }));
vi.mock('@/server/serverSelection', () => ({ applyResolvedServerSelectionNonFocusing: vi.fn() }));
vi.mock('@/server/serverProfiles', () => ({
  adoptServerProfileHomeConnectionDescriptor: vi.fn(),
  upsertServerProfileByUrl: vi.fn(),
  useServerProfile: vi.fn(),
}));

import { handleAuthEnrollRemote } from './enrollRemote';

describe('handleAuthEnrollRemote cancellation ownership', () => {
  it.each([false, true])('cancels a pending enrollment stdin read (managed: %s)', async managed => {
    const input = new PassThrough();
    const caller = new AbortController();
    const stdin = vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as unknown as typeof process.stdin);
    input.write('{');
    const outcome = handleAuthEnrollRemote([
      '--json-lines', '--home-target-stdin', ...(managed ? ['--managed-enrollment-stdin'] : []),
    ], caller.signal).then(
      () => 'completed',
      (error: unknown) => error,
    );
    try {
      await vi.waitFor(() => expect(input.readableLength).toBe(0));
      caller.abort();
      await expect(Promise.race([outcome, setImmediate('still reading stdin')])).resolves.toMatchObject({ name: 'AbortError' });
    } finally {
      input.destroy();
      stdin.mockRestore();
      await outcome;
    }
  });

  it('does not read or prepare a Home target when the command is already cancelled', async () => {
    const caller = new AbortController();
    caller.abort();
    const readStandaloneEnrollmentInput = vi.fn(async () => ({ homeTarget: { kind: 'https_url' as const, url: 'https://home.example.test' } }));
    const prepareHomeTarget = vi.fn();

    await expect(handleAuthEnrollRemote(
      ['--json-lines', '--home-target-stdin'],
      caller.signal,
      { readStandaloneEnrollmentInput, prepareHomeTarget },
    )).rejects.toMatchObject({ name: 'AbortError' });

    expect(readStandaloneEnrollmentInput).not.toHaveBeenCalled();
    expect(prepareHomeTarget).not.toHaveBeenCalled();
  });

  it('composes caller cancellation with process-signal cancellation at the enrollment boundary', async () => {
    const caller = new AbortController();
    let observedSignal: AbortSignal | undefined;
    const pending = handleAuthEnrollRemote(
      ['--json-lines', '--home-target-stdin'],
      caller.signal,
      {
        readStandaloneEnrollmentInput: async () => ({ homeTarget: { kind: 'https_url', url: 'https://home.example.test' } }),
        prepareHomeTarget: async () => ({ profileId: 'home', target: {} as never }),
        runEnrollment: async ({ signal }) => {
          observedSignal = signal;
          return await new Promise<never>((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
          });
        },
        useHomeProfile: async () => ({}) as never,
        writeOutput: async () => undefined,
      },
    );
    await vi.waitFor(() => expect(observedSignal).toBeDefined());

    caller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(observedSignal?.aborted).toBe(true);
  });

  it('does not focus the prepared Home when enrollment completes after cancellation', async () => {
    const caller = new AbortController();
    const useHomeProfile = vi.fn();

    await expect(handleAuthEnrollRemote(
      ['--json-lines', '--home-target-stdin'],
      caller.signal,
      {
        readStandaloneEnrollmentInput: async () => ({ homeTarget: { kind: 'https_url', url: 'https://home.example.test' } }),
        prepareHomeTarget: async () => ({ profileId: 'home', target: {} as never }),
        runEnrollment: async () => {
          caller.abort();
          return {
            success: true,
            homeServerIdentityId: 'srv_home',
            machineId: 'machine',
            encryptionType: 'tokenOnly',
            pairingAuthentication: 'v3',
            remoteProfileId: 'home',
          };
        },
        useHomeProfile,
        writeOutput: async () => undefined,
      },
    )).rejects.toMatchObject({ name: 'AbortError' });

    expect(useHomeProfile).not.toHaveBeenCalled();
  });
});
