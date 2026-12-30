import { type MachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { AUTHENTICATION_DECLINED_EXIT_CODE } from './exitCodes';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StoredCredentials } from '@/persistence';
import type { ActiveServerStoredTokenValidationResult } from '@/auth/validateStoredAuthTokenAgainstActiveServer';
import { createEnvKeyScope } from '@/testkit/env/envScope';

const authAndSetupMachineIfNeededMock = vi.hoisted(() => vi.fn(async (_opts?: unknown) => ({
  machineId: 'm1',
  credentials: { token: 't1', encryption: { type: 'legacy' as const, secret: new Uint8Array(32) } },
})));
const validateStoredAuthTokenAgainstActiveServerMock = vi.hoisted(() =>
  vi.fn<(token: string) => Promise<ActiveServerStoredTokenValidationResult>>(async () => ({ state: 'valid', httpStatus: 200, accountId: 'account-1' })),
);
const readStoredCredentialsMock = vi.hoisted(() => vi.fn<() => Promise<StoredCredentials | null>>(async () => null));
const readCustodyMock = vi.hoisted(() => vi.fn<() => Promise<StoredCredentials | null>>(async () => null));
const isInteractiveTerminalMock = vi.hoisted(() => vi.fn(() => false));
const promptConfirmYesNoMock = vi.hoisted(() => vi.fn(async () => false));
const readMachineRegistrationMock = vi.hoisted(() => vi.fn<() => Promise<MachineRegistration>>(async () => ({})));
const clearCredentialsMock = vi.hoisted(() => vi.fn(async () => {}));
const inspectDaemonMock = vi.hoisted(() => vi.fn<() => Promise<
  { status: 'not-running' } | { status: 'starting'; state: { homeRoute: { carrier: null; waitingReason: 'sign_in_refused' } } }
>>(async () => ({ status: 'not-running' })));
const stopDaemonMock = vi.hoisted(() => vi.fn(async () => ({ status: 'not_running' as const })));
const isDaemonStopIncompleteErrorMock = vi.hoisted(() => vi.fn((error: unknown) => (
  typeof error === 'object'
  && error !== null
  && (error as { code?: unknown }).code === 'daemon_stop_incomplete'
)));

vi.mock('@/ui/auth', () => ({
  authAndSetupMachineIfNeeded: (opts?: unknown) => authAndSetupMachineIfNeededMock(opts),
  resolveMachineSignInRePairTarget: async () => ({ machineId: 'machine-1' }),
}));

vi.mock('@/terminal/prompts/promptInput', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/terminal/prompts/promptInput')>(),
  isInteractiveTerminal: () => isInteractiveTerminalMock(),
}));
vi.mock('@/terminal/prompts/promptConfirmYesNo', () => ({ promptConfirmYesNo: () => promptConfirmYesNoMock() }));

vi.mock('@/auth/validateStoredAuthTokenAgainstActiveServer', () => ({
  validateStoredAuthTokenAgainstActiveServer: (token: string) => validateStoredAuthTokenAgainstActiveServerMock(token),
}));

vi.mock('@/persistence', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials: () => readStoredCredentialsMock(),
  readStoredCredentialCustodyForServerId: () => readCustodyMock(),
  clearCredentials: () => clearCredentialsMock(),
}));
vi.mock('@/daemon/machineIdentity/machineRegistrationStore', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/machineIdentity/machineRegistrationStore')>(),
  readMachineRegistration: () => readMachineRegistrationMock(),
}));

vi.mock('@/daemon/controlClient', () => ({
  inspectDaemonRunningStateAndCleanupStaleState: () => inspectDaemonMock(),
  isDaemonStopIncompleteError: (error: unknown) => isDaemonStopIncompleteErrorMock(error),
  stopDaemon: () => stopDaemonMock(),
}));

vi.mock('@/ui/logger', () => ({
  logger: {
    debug: vi.fn(),
  },
}));

function createJwtWithSubject(subject: string): string {
  return [
    Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url'),
    Buffer.from(JSON.stringify({ sub: subject })).toString('base64url'),
    '',
  ].join('.');
}

describe('happier auth login', () => {
  const envScope = createEnvKeyScope([
    'HAPPIER_AUTH_METHOD',
    'HAPPIER_AUTH_PRINT_CONFIGURE_LINKS',
    'HAPPIER_AUTH_WAIT_TIMEOUT_MS',
  ]);

  beforeEach(() => {
    // This test relies on per-file module mocks; ensure we never reuse a cached login module
    // from a prior test file executed in the same forked worker.
    vi.resetModules();
  });

  afterEach(() => {
    envScope.restore();
    authAndSetupMachineIfNeededMock.mockReset();
    authAndSetupMachineIfNeededMock.mockResolvedValue({
      machineId: 'm1',
      credentials: { token: 't1', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
    });
    validateStoredAuthTokenAgainstActiveServerMock.mockReset();
    validateStoredAuthTokenAgainstActiveServerMock.mockResolvedValue({ state: 'valid', httpStatus: 200, accountId: 'account-1' });
    readStoredCredentialsMock.mockReset();
    readStoredCredentialsMock.mockResolvedValue(null);
    readCustodyMock.mockReset();
    readCustodyMock.mockResolvedValue(null);
    isInteractiveTerminalMock.mockReset();
    isInteractiveTerminalMock.mockReturnValue(false);
    promptConfirmYesNoMock.mockReset();
    promptConfirmYesNoMock.mockResolvedValue(false);
    readMachineRegistrationMock.mockReset();
    readMachineRegistrationMock.mockResolvedValue({});
    clearCredentialsMock.mockReset();
    inspectDaemonMock.mockReset();
    inspectDaemonMock.mockResolvedValue({ status: 'not-running' });
    stopDaemonMock.mockReset();
    stopDaemonMock.mockResolvedValue({ status: 'not_running' });
    isDaemonStopIncompleteErrorMock.mockClear();
    vi.resetModules();
  });

  it('sets HAPPIER_AUTH_METHOD before running the auth flow', async () => {
    delete process.env.HAPPIER_AUTH_METHOD;
    readStoredCredentialsMock.mockResolvedValue({
      token: 'valid-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32) },
    });
    readMachineRegistrationMock.mockResolvedValue({ machineId: 'machine-1', confirmedByServer: true });
    let authMethodAtFlowStart: string | undefined;
    validateStoredAuthTokenAgainstActiveServerMock.mockImplementationOnce(async () => {
      authMethodAtFlowStart = process.env.HAPPIER_AUTH_METHOD;
      return { state: 'valid', httpStatus: 200, accountId: 'account-1' };
    });
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const { handleAuthLogin } = await import('./login');
      await handleAuthLogin(['--method', 'web']);

      expect(authMethodAtFlowStart).toBe('web');
      expect(process.env.HAPPIER_AUTH_METHOD).toBe('web');
      expect(authAndSetupMachineIfNeededMock).not.toHaveBeenCalled();
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it('prints a friendly error and exits before auth when --method is invalid', async () => {
    delete process.env.HAPPIER_AUTH_METHOD;

    class ExitError extends Error {
      readonly code: number;

      constructor(code: number) {
        super(`process.exit(${code})`);
        this.code = code;
      }
    }

    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: string | number | null) => {
      throw new ExitError(typeof code === 'number' ? code : 0);
    }) as typeof process.exit);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const { handleAuthLogin } = await import('./login');
      let thrown: unknown = null;
      try {
        await handleAuthLogin(['--method', 'nope']);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(ExitError);
      expect((thrown as ExitError).code).toBe(1);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(errorSpy.mock.calls[0]?.[0]).toMatch(/Invalid --method/i);
      expect(authAndSetupMachineIfNeededMock).not.toHaveBeenCalled();
    } finally {
      exitSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it('sets HAPPIER_AUTH_PRINT_CONFIGURE_LINKS=1 when flag is present', async () => {
    delete process.env.HAPPIER_AUTH_PRINT_CONFIGURE_LINKS;
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const { handleAuthLogin } = await import('./login');
      await handleAuthLogin(['--print-configure-links']);
      expect(process.env.HAPPIER_AUTH_PRINT_CONFIGURE_LINKS).toBe('1');
      expect(authAndSetupMachineIfNeededMock).toHaveBeenCalled();
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it('does not set HAPPIER_AUTH_PRINT_CONFIGURE_LINKS when flag is absent', async () => {
    delete process.env.HAPPIER_AUTH_PRINT_CONFIGURE_LINKS;
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const { handleAuthLogin } = await import('./login');
      await handleAuthLogin([]);
      expect(process.env.HAPPIER_AUTH_PRINT_CONFIGURE_LINKS).toBeUndefined();
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it.each([false, true])('explains whether the Home stays selected (persist: %s)', async (persist) => {
    const home = await mkdtemp(join(tmpdir(), 'happier-auth-selection-'));
    const selectionEnv = createEnvKeyScope(['HOME', 'HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID',
      'HAPPIER_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
    selectionEnv.patch({ HOME: home, HAPPIER_HOME_DIR: home });
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const { handleAuthLogin } = await import('./login');
      await handleAuthLogin(['--server-url', 'https://auth.example.test', ...(persist ? ['--persist'] : [])]);
      const message = output.mock.calls.flat().join(' ');
      expect(message).toContain('Signed in');
      expect(message.includes('--persist to keep this Home selected for later commands')).toBe(!persist);
    } finally {
      output.mockRestore();
      selectionEnv.restore();
      await rm(home, { recursive: true, force: true });
    }
  });

  it('passes a positive --wait-timeout to the auth polling owner', async () => {
    delete process.env.HAPPIER_AUTH_WAIT_TIMEOUT_MS;
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const { handleAuthLogin } = await import('./login');
      await handleAuthLogin(['--wait-timeout', '300']);
      expect(process.env.HAPPIER_AUTH_WAIT_TIMEOUT_MS).toBe('300000');
      expect(authAndSetupMachineIfNeededMock).toHaveBeenCalled();
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it('passes setup-managed caller intent when setup owns daemon reconciliation', async () => {
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const { handleAuthLogin } = await import('./login');
      await handleAuthLogin(['--no-daemon-start']);
      expect(authAndSetupMachineIfNeededMock).toHaveBeenCalledWith({ callerIntent: 'setup-managed', explicitSignIn: true });
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it('threads command cancellation into the authentication owner', async () => {
    const controller = new AbortController();
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const { handleAuthLogin } = await import('./login');
      await handleAuthLogin(['--no-daemon-start'], controller.signal);
      expect(authAndSetupMachineIfNeededMock).toHaveBeenCalledWith({
        callerIntent: 'setup-managed',
        explicitSignIn: true,
        signal: controller.signal,
      });
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it('forwards Account material recovery without replacing the existing Home session', async () => {
    readStoredCredentialsMock.mockResolvedValue({ token: 'committed-home-token', encryption: null });
    readMachineRegistrationMock.mockResolvedValue({
      machineId: 'committed-home-machine',
      confirmedByServer: true,
    });
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const { handleAuthLogin } = await import('./login');
      await handleAuthLogin(['--recover-account-material', '--no-daemon-start']);

      expect(clearCredentialsMock).not.toHaveBeenCalled();
      expect(authAndSetupMachineIfNeededMock).toHaveBeenCalledWith({
        callerIntent: 'setup-managed',
        explicitSignIn: true,
        requireAccountMaterial: true,
      });
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it('maps setup-managed authentication cancellation to a nonzero child outcome', async () => {
    authAndSetupMachineIfNeededMock.mockRejectedValueOnce(Object.assign(
      new Error('Authentication cancelled'),
      { code: 'authentication_cancelled' },
    ));
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: string | number | null) => {
      throw new Error(`process.exit:${String(code ?? '')}`);
    }) as typeof process.exit);
    try {
      const { handleAuthLogin } = await import('./login');
      await expect(handleAuthLogin(['--no-daemon-start'])).rejects.toThrow('process.exit:1');
      expect(authAndSetupMachineIfNeededMock).toHaveBeenCalledWith({ callerIntent: 'setup-managed', explicitSignIn: true });
      expect(exitSpy).toHaveBeenCalledWith(1);
    } finally {
      exitSpy.mockRestore();
      consoleErrorSpy.mockRestore();
      consoleLogSpy.mockRestore();
    }
  });

  it('ends a declined sign-in with one sentence and tells setup that it was declined', async () => {
    authAndSetupMachineIfNeededMock.mockRejectedValueOnce(Object.assign(
      new Error('The request was declined.'),
      { code: 'authentication_declined' },
    ));
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: string | number | null) => {
      throw new Error(`process.exit:${String(code ?? '')}`);
    }) as typeof process.exit);
    try {
      const { handleAuthLogin } = await import('./login');
      await expect(handleAuthLogin(['--no-daemon-start'])).rejects.toThrow(`process.exit:${AUTHENTICATION_DECLINED_EXIT_CODE}`);
      expect(AUTHENTICATION_DECLINED_EXIT_CODE).not.toBe(1);
      expect(consoleErrorSpy.mock.calls.flat().join('\n')).toContain('The request was declined.');
      expect(consoleErrorSpy.mock.calls.flat().join('\n')).not.toContain('Sign-in failed');
    } finally {
      exitSpy.mockRestore();
      consoleErrorSpy.mockRestore();
      consoleLogSpy.mockRestore();
    }
  });

  it('recognizes a valid token-only credential without showing approval guidance', async () => {
    readStoredCredentialsMock.mockResolvedValue({
      token: 'plain-token',
      encryption: null,
    });
    readMachineRegistrationMock.mockResolvedValue({
      machineId: 'plain-machine',
      confirmedByServer: true,
    });
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    try {
      const { handleAuthLogin } = await import('./login');
      await handleAuthLogin(['--wait-timeout', '300']);

      expect(validateStoredAuthTokenAgainstActiveServerMock).toHaveBeenCalledWith('plain-token');
      expect(authAndSetupMachineIfNeededMock).not.toHaveBeenCalled();
      const output = consoleSpy.mock.calls.flat().join('\n');
      expect(output).toContain('Already authenticated');
      expect(output).not.toMatch(/wait.*300 seconds|approval link/iu);
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it('does not report unknown server validation as already authenticated', async () => {
    readStoredCredentialsMock.mockResolvedValue({
      token: 'offline-token',
      encryption: null,
    });
    readMachineRegistrationMock.mockResolvedValue({
      machineId: 'confirmed-machine',
      confirmedByServer: true,
    });
    validateStoredAuthTokenAgainstActiveServerMock.mockResolvedValue({
      state: 'unknown',
      httpStatus: null,
      reasonCode: 'timeout',
    });
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    try {
      const { handleAuthLogin } = await import('./login');
      await handleAuthLogin([]);

      expect(authAndSetupMachineIfNeededMock).toHaveBeenCalledOnce();
      expect(clearCredentialsMock).not.toHaveBeenCalled();
      expect(consoleSpy.mock.calls.flat().join('\n')).not.toContain('Already authenticated');
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it('repairs rejected stored credentials instead of reporting already authenticated', async () => {
    readStoredCredentialsMock.mockResolvedValue({
      token: 'stale-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32) },
    });
    readMachineRegistrationMock.mockResolvedValue({ machineId: 'machine-1' });
    validateStoredAuthTokenAgainstActiveServerMock.mockResolvedValue({
      state: 'invalid',
      httpStatus: 401,
      reasonCode: 'not_authenticated',
    });

    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const { handleAuthLogin } = await import('./login');
      await handleAuthLogin([]);

      expect(validateStoredAuthTokenAgainstActiveServerMock).toHaveBeenCalledWith('stale-token');
      expect(stopDaemonMock).toHaveBeenCalledTimes(1);
      expect(clearCredentialsMock).toHaveBeenCalledTimes(1);
      expect(authAndSetupMachineIfNeededMock).toHaveBeenCalledTimes(1);
      expect(consoleSpy).not.toHaveBeenCalledWith(expect.stringContaining('Already authenticated'));
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it('does not clear credentials, machine identity, or re-authenticate when invalid-token repair cannot stop the daemon', async () => {
    readStoredCredentialsMock.mockResolvedValue({
      token: 'stale-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32) },
    });
    readMachineRegistrationMock.mockResolvedValue({ machineId: 'machine-1' });
    validateStoredAuthTokenAgainstActiveServerMock.mockResolvedValue({
      state: 'invalid',
      httpStatus: 401,
      reasonCode: 'not_authenticated',
    });
    const incomplete = Object.assign(new Error('daemon stop incomplete'), {
      code: 'daemon_stop_incomplete',
      reason: 'process_identity_unverified',
      pid: 12345,
    });
    stopDaemonMock.mockRejectedValueOnce(incomplete);
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    try {
      const { handleAuthLogin } = await import('./login');

      await expect(handleAuthLogin([])).rejects.toBe(incomplete);

      expect(clearCredentialsMock).not.toHaveBeenCalled();
      expect(authAndSetupMachineIfNeededMock).not.toHaveBeenCalled();
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it('leaves a daemon waiting for a new sign-in running during force login', async () => {
    inspectDaemonMock.mockResolvedValue({
      status: 'starting', state: { homeRoute: { carrier: null, waitingReason: 'sign_in_refused' } },
    });
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const { handleAuthLogin } = await import('./login');
      await handleAuthLogin(['--force', '--yes']);
      expect(stopDaemonMock).not.toHaveBeenCalled();
      expect(authAndSetupMachineIfNeededMock).toHaveBeenCalledWith(
        expect.objectContaining({ requireManualSignIn: true, deferDaemonAutostart: true }),
      );
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it('does not clear credentials, machine identity, or re-authenticate when force login cannot stop the daemon', async () => {
    readStoredCredentialsMock.mockResolvedValue({
      token: createJwtWithSubject('account-force'),
      encryption: { type: 'legacy', secret: new Uint8Array(32) },
    });
    const incomplete = Object.assign(new Error('daemon stop incomplete'), {
      code: 'daemon_stop_incomplete',
      reason: 'force_kill_unconfirmed',
      pid: 54321,
    });
    stopDaemonMock.mockRejectedValueOnce(incomplete);
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    try {
      const { handleAuthLogin } = await import('./login');

      await expect(handleAuthLogin(['--force'])).rejects.toBe(incomplete);

      expect(clearCredentialsMock).not.toHaveBeenCalled();
      expect(authAndSetupMachineIfNeededMock).not.toHaveBeenCalled();
    } finally {
      consoleSpy.mockRestore();
    }
  });

  describe('when the recovery key saved here may be the only copy', () => {
    const recoveryKey = { type: 'legacy' as const, secret: new Uint8Array(32) };
    const rejected = { state: 'invalid', httpStatus: 401, reasonCode: 'not_authenticated' } as const;

    it.each([
      ['--force', ['--force'], null],
      ['--force --keep-machine-id', ['--force', '--keep-machine-id'], null],
      ['a sign-in the Home rejects', [], rejected],
    ])('asks before %s removes it and leaves everything alone when declined', async (_name, args, validation) => {
      readCustodyMock.mockResolvedValue({ token: 'stale-token', encryption: recoveryKey });
      readStoredCredentialsMock.mockResolvedValue({ token: 'stale-token', encryption: recoveryKey });
      if (validation) validateStoredAuthTokenAgainstActiveServerMock.mockResolvedValue(validation);
      isInteractiveTerminalMock.mockReturnValue(true);
      promptConfirmYesNoMock.mockResolvedValue(false);
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        const { handleAuthLogin } = await import('./login');
        await handleAuthLogin(args);

        expect(promptConfirmYesNoMock).toHaveBeenCalledOnce();
        expect(stopDaemonMock).not.toHaveBeenCalled();
        expect(clearCredentialsMock).not.toHaveBeenCalled();
        expect(authAndSetupMachineIfNeededMock).not.toHaveBeenCalled();

        promptConfirmYesNoMock.mockClear();
        await handleAuthLogin([...args, '--yes']);
        expect(promptConfirmYesNoMock).not.toHaveBeenCalled();
        expect(stopDaemonMock).toHaveBeenCalledOnce();
        expect(authAndSetupMachineIfNeededMock).toHaveBeenCalledOnce();
      } finally {
        consoleSpy.mockRestore();
      }
    });

    it('refuses without a terminal and removes nothing', async () => {
      readCustodyMock.mockResolvedValue({ token: 'stale-token', encryption: recoveryKey });
      const { handleAuthLogin } = await import('./login');
      await expect(handleAuthLogin(['--force'])).rejects.toMatchObject({ code: 'invalid_arguments' });
      expect(stopDaemonMock).not.toHaveBeenCalled();
      expect(clearCredentialsMock).not.toHaveBeenCalled();
    });

    it.each([
      ['paired', { type: 'dataKey' as const, publicKey: new Uint8Array(32), machineKey: new Uint8Array(32) }],
      ['token-only', null],
    ])('does not ask for a %s sign-in', async (_name, encryption) => {
      readCustodyMock.mockResolvedValue({ token: 'stale-token', encryption });
      isInteractiveTerminalMock.mockReturnValue(true);
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        const { handleAuthLogin } = await import('./login');
        await handleAuthLogin(['--force']);
        expect(promptConfirmYesNoMock).not.toHaveBeenCalled();
        expect(clearCredentialsMock).toHaveBeenCalledOnce();
      } finally {
        consoleSpy.mockRestore();
      }
    });
  });
});
