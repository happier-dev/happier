import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import Fastify from 'fastify';
import axios, { AxiosError } from 'axios';
import tweetnacl from 'tweetnacl';
import { createKeyChallengeProofSigningInputV3, KeyChallengeV2AuthRequestSchema } from '@happier-dev/protocol/auth/keyChallenge';
import { parseRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { AccountPqEnrollmentMutationRequestV1Schema } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { verifyAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { HomeTargetResolutionError } from '@happier-dev/cli-common/homeTarget';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { logger } from '@/ui/logger';
import { BufferedFileAppender } from '@/ui/logFileAppender';
import { basename, dirname, join } from 'node:path';

import type { BackgroundServiceSetupGuidance } from '@happier-dev/cli-common/systemTasks';
import { resolveInstalledFirstPartyComponentPaths, type SyncInstalledFirstPartyShimsResult } from '@happier-dev/cli-common/firstPartyRuntime';
import { getAgentCliSetupRecommendedIds } from '@happier-dev/agents/cli/runtime';
import type { ActiveServerStoredTokenValidationResult } from '@/auth/validateStoredAuthTokenAgainstActiveServer';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol';
import { captureConsoleLogAndMuteStdout, captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { configuration, reloadConfiguration } from '@/configuration';
import { AUTHENTICATION_DECLINED_EXIT_CODE } from './auth/exitCodes';
import { reconcileCreatedPersonalHome } from './home/createLocalPersonalHome';
import { handleHomeCommand, type HomeCommandDeps } from './home';
import type { CliAccountServiceSetupEntryInput } from '@/auth/accountService/cliAccountServiceSetupEntry';
import { runCliAccountServiceHomeEntry } from '@/auth/accountService/cliAccountServiceHomeEntry';
import {
  createCliAccountServiceSessionOwner,
  resolveCliAccountServiceSessionRecordPath,
} from '@/auth/accountService/cliAccountServiceSession';

const { validateStoredAuthTokenAgainstActiveServerMock } = vi.hoisted(() => ({
  validateStoredAuthTokenAgainstActiveServerMock: vi.fn<
    (token: string) => Promise<ActiveServerStoredTokenValidationResult>
  >(async () => ({ state: 'valid', httpStatus: 200, accountId: 'account-1' })),
}));

vi.mock('@/auth/validateStoredAuthTokenAgainstActiveServer', () => ({
  validateStoredAuthTokenAgainstActiveServer: (token: string) => validateStoredAuthTokenAgainstActiveServerMock(token),
}));

function stripAnsi(value: string): string {
  return value.replace(/\u001B\[[0-9;]*m/g, '');
}

function createBackgroundServiceSetupGuidance(
  overrides: Partial<BackgroundServiceSetupGuidance> = {},
): BackgroundServiceSetupGuidance {
  return {
    targetReleaseChannel: 'stable',
    targetServerUrl: 'https://relay.example.test',
    currentHappierHomeDir: null,
    currentDefaultReleaseChannel: 'stable',
    managedReleaseChannels: [],
    manualRelayOwner: null,
    exactDefaultServiceExists: false,
    exactDefaultServiceRunning: false,
    conflictingServices: [],
    foreignHomeConflictingServices: [],
    shouldOfferDefaultReleaseChannelSwitch: false,
    shouldPromptForManualRelayTakeover: false,
    shouldPromptForServiceReplacement: false,
    ...overrides,
  };
}

async function completeAccountServiceHomeEntry(
  input: CliAccountServiceSetupEntryInput,
  home: Readonly<{ homeServerIdentityId: string; profileId: string; selection: 'sole' | 'preferred' }> = {
    homeServerIdentityId: 'srv_home',
    profileId: 'home',
    selection: 'preferred',
  },
) {
  const { addServerProfile } = await import('@/server/serverProfiles');
  await addServerProfile({ name: home.profileId, serverUrl: 'https://entered-home.example.test',
    webappUrl: 'https://entered-home.example.test', use: true });
  const continuation = await input.continueMachineAndService?.({
    homeServerIdentityId: home.homeServerIdentityId,
    profileId: home.profileId,
  });
  if (!continuation) throw new Error('Expected setup to provide the Account Service continuation.');
  return continuation?.kind === 'continued'
    ? { kind: 'home_entered' as const, ...home }
    : continuation;
}

/** A distributed CLI names Happier Cloud in its build profile; a source build has no default Home. */
const DISTRIBUTED_CLOUD_PROFILE = JSON.stringify({
  accountService: { url: 'https://api.happier.dev' },
  home: { url: 'https://api.happier.dev', webappUrl: 'https://cloud.happier.dev' },
});

describe('happier setup', () => {
  let output = captureConsoleLogAndMuteStdout();
  let setupModule: typeof import('./setup');
  type HandleSetupCommand = typeof setupModule.handleSetupCommand;
  const envKeys = [
    'HAPPIER_HOME_DIR',
    'HAPPIER_SERVER_URL',
    'HAPPIER_LOCAL_SERVER_URL',
    'HAPPIER_PUBLIC_SERVER_URL',
    'HAPPIER_WEBAPP_URL',
    'HAPPIER_ACTIVE_SERVER_ID',
    'HAPPIER_NONINTERACTIVE',
    'HAPPIER_BUILD_DEFAULT_PROFILE_JSON',
    'HAPPIER_CLI_INVOKER_NAME',
    'PATH',
    'HOME',
  ] as const;

/**
 * Agent CLI resolution honours a `HAPPIER_<AGENT>_PATH` override, and this
 * machine may have one exported. Clearing every override is what makes "no agent
 * is installed here" a property of the temp home rather than of the developer.
 */
function withoutAgentCliPathOverrides(): () => void {
  const cleared = Object.keys(process.env).filter((key) => /^HAPPIER_[A-Z0-9_]+_PATH$/u.test(key));
  const previous = cleared.map((key) => [key, process.env[key]] as const);
  for (const key of cleared) delete process.env[key];
  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}
  let envScope = createEnvKeyScope(envKeys);

  beforeAll(async () => {
    setupModule = await import('./setup');
  });

  beforeEach(() => {
    // As shipped: the build names a sign-in service.
    process.env.HAPPIER_BUILD_DEFAULT_PROFILE_JSON = JSON.stringify({ accountService: { url: 'https://api.happier.dev' } });
    output.restore();
    output = captureConsoleLogAndMuteStdout();
    validateStoredAuthTokenAgainstActiveServerMock.mockReset();
    validateStoredAuthTokenAgainstActiveServerMock.mockResolvedValue({ state: 'valid', httpStatus: 200, accountId: 'account-1' });
    process.exitCode = undefined;
  });

  afterEach(() => {
    output.restore();
    envScope.restore();
    envScope = createEnvKeyScope(envKeys);
    vi.unstubAllGlobals();
    reloadConfiguration();
  });

  const handleSetupCommand: HandleSetupCommand = async (args, deps = {}, signal) => {
    await setupModule.handleSetupCommand(args, {
      listInstalledAgentIdsFn: async () => [],
      ...deps,
    }, signal);
  };

  async function importHandleSetupCommand(): Promise<Readonly<{ handleSetupCommand: HandleSetupCommand }>> {
    reloadConfiguration();
    return { handleSetupCommand };
  }

  it('reconciles an authenticated created Home exactly once without reporting setup incomplete', async () => {
    const previousExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      const { handleSetupCommand } = await importHandleSetupCommand();
      const useProfile = vi.fn(async () => ({ id: 'personal-home' } as never));
      const reload = vi.fn();
      const setupInvocations: string[][] = [];
      const serviceSteps: string[][] = [];
      output.logs.length = 0;

      await reconcileCreatedPersonalHome('personal-home', {
        useProfile,
        reload,
        quiet: true,
        runSetup: async (args, setupDeps) => {
          setupInvocations.push([...args]);
          await handleSetupCommand(args, {
            ...setupDeps,
            applyServerSelectionFromArgs: async (selectionArgs) => selectionArgs.filter(
              (argument) => argument !== '--server' && argument !== 'personal-home' && argument !== '--persist',
            ),
            readCredentialsFn: async () => ({ token: 'personal-home-token', encryption: null }),
            readMachineRegistrationFn: async () => ({ machineId: 'machine-local', confirmedByServer: true }),
            isInteractiveTerminalFn: () => false,
            isUserServiceManagerAvailableFn: () => true,
            readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance(),
            runHappyCliStepFn: async (argv) => {
              serviceSteps.push([...argv]);
              return 0;
            },
            listInstalledAgentIdsFn: async () => ['codex'],
          });
        },
      });

      expect(useProfile).toHaveBeenCalledOnce();
      expect(reload).toHaveBeenCalledOnce();
      expect(setupInvocations).toEqual([['--server', 'personal-home', '--skip-providers', '--yes']]);
      expect(serviceSteps).toEqual([['service', 'install'], ['service', 'start']]);
      expect(output.logs).toEqual([]);
      expect(process.exitCode).toBeUndefined();
    } finally {
      process.exitCode = previousExitCode;
    }
  });

  it('continues interactive Home creation through the real setup adapter before pairing or readiness output', async () => {
    const { handleSetupCommand } = await importHandleSetupCommand();
    const serviceSteps: string[][] = [];
    const order: string[] = [];
    let serviceExitCode = 0;
    const pairDevice = vi.fn(async () => {
      order.push('pair');
      return { kind: 'completed' as const, requestedDeviceLabel: 'Phone' };
    });
    const linkAccount = vi.fn(async () => {
      order.push('link');
      return { kind: 'linked' as const, homeServerIdentityId: 'srv_personal_home' };
    });
    const deps: HomeCommandDeps = {
      createRunner: () => { throw new Error('system-task runner is not used by local creation'); },
      resolvePath: (value) => value,
      isInteractiveTerminal: () => true,
      promptInput: async () => 'yes',
      sleep: async () => undefined,
      resolveDefaultChannel: () => 'dev',
      createPersonalHome: async () => {
        order.push('create');
        return {
          profileId: 'personal-home',
          homeServerIdentityId: 'srv_personal_home',
          canonicalServerUrl: 'http://127.0.0.1:43123',
          accountCreated: true,
        };
      },
      reconcileCreatedHome: async (profileId, options) => {
        order.push('reconcile');
        await reconcileCreatedPersonalHome(profileId, {
          ...options,
          useProfile: async () => ({ id: profileId } as never),
          reload: vi.fn(),
          runSetup: async (args, setupDeps) => await handleSetupCommand(args, {
            ...setupDeps,
            applyServerSelectionFromArgs: async (selectionArgs) => selectionArgs.filter(
              (argument) => argument !== '--server' && argument !== profileId && argument !== '--persist',
            ),
            readCredentialsFn: async () => ({ token: 'personal-home-token', encryption: null }),
            readMachineRegistrationFn: async () => ({ machineId: 'machine-local', confirmedByServer: true }),
            isInteractiveTerminalFn: () => false,
            isUserServiceManagerAvailableFn: () => true,
            readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance(),
            runHappyCliStepFn: async (argv) => {
              serviceSteps.push([...argv]);
              order.push(argv.join(' '));
              return serviceExitCode;
            },
            listInstalledAgentIdsFn: async () => ['codex'],
          }),
        });
      },
      pairDevice,
      linkAccount,
    };

    output.logs.length = 0;
    await handleHomeCommand(['create', '--link-account', 'auto'], deps);

    expect(serviceSteps).toEqual([['service', 'install'], ['service', 'start']]);
    expect(order).toEqual(['create', 'reconcile', 'service install', 'service start', 'pair', 'link']);
    expect(process.exitCode).toBeUndefined();
    expect(output.logs.some((line) => line.includes('Personal Home ready'))).toBe(true);

    serviceExitCode = 17;
    serviceSteps.length = 0;
    order.length = 0;
    pairDevice.mockClear();
    linkAccount.mockClear();
    output.logs.length = 0;
    await expect(handleHomeCommand(['create', '--link-account', 'auto'], deps)).rejects.toMatchObject({
      code: 'home_create_reconciliation_failed',
    });
    expect(serviceSteps).toEqual([['service', 'install']]);
    expect(pairDevice).not.toHaveBeenCalled();
    expect(linkAccount).not.toHaveBeenCalled();
    expect(output.logs.some((line) => line.includes('Personal Home ready'))).toBe(false);
  });

  it('starts Happier directly where the computer has no service manager, and says so', async () => {
    await withTempDir('happier-setup-no-service-manager-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const steps: string[][] = [];
      const prompts: string[] = [];

      await handleSetupCommand(['--skip-providers'], {
        readCredentialsFn: async () => null,
        readMachineRegistrationFn: async () => ({}),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async (prompt) => {
          prompts.push(prompt);
          return prompt.includes('How would you like to set up this computer?') ? 'f' : '';
        },
        runAccountServiceHomeEntryFn: async (input) => await completeAccountServiceHomeEntry(input),
        isUserServiceManagerAvailableFn: () => false,
        readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance(),
        runHappyCliStepFn: async (argv) => {
          steps.push([...argv]);
          return 0;
        },
        listInstalledAgentIdsFn: async () => ['codex'],
      });

      expect(steps).toEqual([['daemon', 'start']]);
      const text = stripAnsi(output.logs.join('\n'));
      expect(text).toContain('may link or create its Account');
      expect(prompts.filter((prompt) => prompt.includes('[Y/n]'))).toEqual([]);
      expect(text).toContain('Setup complete');
      expect(text).toContain('daemon start');
    });
  });

  it('prints a setup_plan JSON envelope', async () => {
    await withTempDir('happier-setup-plan-json-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      output.restore();
      const jsonOutput = captureStdoutJsonOutput();
      try {
        await handleSetupCommand(['plan', '--relay-url', 'https://relay.example.test', '--json']);
        const parsed = jsonOutput.json<any>();
        expect(parsed.v).toBe(1);
        expect(parsed.ok).toBe(true);
        expect(parsed.kind).toBe('setup_plan');
        expect(parsed.data?.relayUrl).toBe('https://relay.example.test');
        expect(Array.isArray(parsed.data?.steps)).toBe(true);
        expect(parsed.data.steps.length).toBeGreaterThan(0);
      } finally {
        jsonOutput.restore();
        output = captureConsoleLogAndMuteStdout();
      }
    });
  });

  it('renders --help output as a structured help page', async () => {
    await withTempDir('happier-setup-help-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      await handleSetupCommand(['--help']);
      const text = stripAnsi(output.logs.join('\n'));
      expect(text).toContain('setup');
      expect(text).toContain('Usage:');
      expect(text).toContain('happier setup plan');
      expect(text).toContain('Examples:');
      const providerArgs = getAgentCliSetupRecommendedIds().map((id) => `--provider ${id}`).join(' ');
      expect(text).toContain(`happier setup --home-url https://home.example.test ${providerArgs}`);
      expect(text).not.toContain('happier setup --home-url https://home.example.test --provider codex --provider claude');
      expect(text).toContain('Notes:');
      expect(text).toContain('Connects this computer to a Home');
      expect(text).not.toContain('Sets up this computer for a Relay');
      expect(text).not.toContain('Description:');
    });
  });

  it('prints a numbered setup plan in non-JSON plan mode', async () => {
    await withTempDir('happier-setup-plan-text-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      await handleSetupCommand(['plan', '--relay-url', 'https://relay.example.test']);
      const text = stripAnsi(output.logs.join('\n'));
      expect(output.logs[0]?.startsWith('\n')).toBe(false);
      expect(text).toContain('Setup plan');
      expect(text).toContain('Home:');
      expect(text).toContain('https://relay.example.test');
      expect(text).toContain('1. happier auth login');
    });
  });

  it('applies an explicit relay with --yes, then stops before the human-approved auth step', async () => {
    await withTempDir('happier-setup-run-noninteractive-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();

      const calls: string[][] = [];
      const previousExitCode = process.exitCode;
      const applyServerSelectionFromArgs = async (args: string[]) => {
        expect(args).toEqual([
          '--server-url',
          'https://relay.example.test',
          '--persist',
          '--yes',
        ]);
        return ['--yes'];
      };

      try {
        await handleSetupCommand(
          ['--relay-url', 'https://relay.example.test', '--yes'],
          {
            applyServerSelectionFromArgs,
            readCredentialsFn: async () => null,
            isUserServiceManagerAvailableFn: () => true,
            readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance(),
            isInteractiveTerminalFn: () => false,
            promptInputFn: async () => {
              throw new Error('prompt should not be used');
            },
            runHappyCliStepFn: async (argv) => {
              calls.push([...argv]);
              return 0;
            },
          },
        );

        expect(calls).toEqual([]);
        const text = stripAnsi(output.logs.join('\n'));
        expect(text).toContain('signing in has to be approved on a device');
        expect(text).toContain('happier setup --relay-url https://relay.example.test');
        expect(process.exitCode).toBe(1);
      } finally {
        process.exitCode = previousExitCode;
      }
    });
  });

  it.each([false, true])('finishes --yes without a question when the named Home is already signed in (terminal: %s)', async (terminal) => {
    await withTempDir('happier-setup-yes-valid-home-incomplete-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://home.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const child = vi.fn(async (_argv: readonly string[]) => 0);
      const previousExitCode = process.exitCode;
      process.exitCode = undefined;
      try {
        await handleSetupCommand(['--home-url', 'https://home.example.test', '--yes'], {
          applyServerSelectionFromArgs: async (selectionArgs) => selectionArgs.filter(
            (argument) => !['--server-url', 'https://home.example.test', '--yes'].includes(argument),
          ),
          readCredentialsFn: async () => ({ token: 'valid-token', encryption: null }),
          readMachineRegistrationFn: async () => ({ machineId: 'machine', confirmedByServer: true }),
          isInteractiveTerminalFn: () => terminal,
          promptInputFn: async () => { throw new Error('--yes must not ask'); },
          isUserServiceManagerAvailableFn: () => true,
          readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance(),
          runHappyCliStepFn: child,
        });

        expect(child.mock.calls.map(([argv]) => argv)).toEqual([
          ['service', 'install'],
          ['service', 'start'],
          ['agents', 'setup', '--yes'],
        ]);
        expect(stripAnsi(output.logs.join('\n'))).toContain('Setup complete.');
        expect(process.exitCode).toBeUndefined();
      } finally {
        process.exitCode = previousExitCode;
      }
    });
  });

  it('keeps another service under --yes, without a question, and names the flag that replaces it', async () => {
    await withTempDir('happier-setup-yes-conflict-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://home.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const child = vi.fn(async () => 0);
      const run = async (...flags: string[]) => await handleSetupCommand(['--home-url', 'https://home.example.test', '--yes', ...flags], {
        readCredentialsFn: async () => ({ token: 'valid-token', encryption: null }),
        readMachineRegistrationFn: async () => ({ machineId: 'machine', confirmedByServer: true }),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async () => { throw new Error('--yes must not ask'); },
        isUserServiceManagerAvailableFn: () => true,
        readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance({ shouldPromptForServiceReplacement: true }),
        runHappyCliStepFn: child,
      });

      await run();
      expect(child).not.toHaveBeenCalled();
      expect(stripAnsi(output.logs.join('\n'))).toContain('--replace-services');
      expect(process.exitCode).toBe(1);

      output.restore();
      const jsonOutput = captureStdoutJsonOutput();
      try {
        await run('--json');
        expect(jsonOutput.json()).toMatchObject({ ok: false, kind: 'setup', error: { code: 'service_reconciliation_declined' } });
      } finally {
        jsonOutput.restore();
        output = captureConsoleLogAndMuteStdout();
      }
      expect(child).not.toHaveBeenCalled();
    });
  });

  it.each([
    [0, { ok: true, kind: 'setup', data: { relayUrl: 'https://home.example.test' } }],
    [17, { ok: false, kind: 'setup', error: { code: 'setup_failed', message: expect.stringContaining('happier service install') } }],
  ])('writes one JSON result when --yes --json runs its steps (step exit %s)', async (stepExit, expected) => {
    await withTempDir('happier-setup-yes-json-complete-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://home.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      output.restore();
      const jsonOutput = captureStdoutJsonOutput();
      try {
        await handleSetupCommand(['--home-url', 'https://home.example.test', '--yes', '--json'], {
          readCredentialsFn: async () => ({ token: 'valid-token', encryption: null }),
          readMachineRegistrationFn: async () => ({ machineId: 'machine', confirmedByServer: true }),
          isInteractiveTerminalFn: () => false,
          isUserServiceManagerAvailableFn: () => true,
          readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance(),
          runHappyCliStepFn: async () => stepExit,
        });
        expect(jsonOutput.json()).toMatchObject(expected);
        expect(process.exitCode ?? 0).toBe(stepExit);
      } finally {
        jsonOutput.restore();
        output = captureConsoleLogAndMuteStdout();
      }
    });
  });

  it('reports a missing sign-in as JSON when --yes names a Home', async () => {
    await withTempDir('happier-setup-yes-json-incomplete-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      output.restore();
      const jsonOutput = captureStdoutJsonOutput();
      try {
        await handleSetupCommand(['--home-url', 'https://home.example.test', '--yes', '--json'], {
          applyServerSelectionFromArgs: async () => ['--yes', '--json'],
          readCredentialsFn: async () => null,
          isInteractiveTerminalFn: () => false,
        });
        expect(jsonOutput.json()).toMatchObject({
          v: 1,
          ok: false,
          kind: 'setup',
          error: {
            code: 'interactive_approval_required', state: 'incomplete', targetApplied: true,
            continuation: 'happier setup --home-url https://home.example.test',
          },
        });
        expect(process.exitCode).toBe(1);
      } finally {
        jsonOutput.restore();
        output = captureConsoleLogAndMuteStdout();
      }
    });
  });

  it('resolves and adopts an Iroh-only descriptor, then focuses it only after authentication succeeds', async () => {
    await withTempDir('happier-setup-iroh-descriptor-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const descriptor: HomeConnectionDescriptorV1 = {
        v: 1,
        homeServerIdentityId: 'srv_iroh_home',
        canonicalServerUrl: 'http://127.0.0.1:3005',
        revision: 1,
        endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }],
      };
      const resolveHomeTargetFn = vi.fn(async () => ({
        profileId: null,
        homeServerIdentityId: descriptor.homeServerIdentityId,
        descriptor,
        canonicalAuthUrl: descriptor.canonicalServerUrl,
        applicationUrl: descriptor.canonicalServerUrl,
        webappUrl: 'https://app.happier.dev',
        credentialDestination: {
          v: 1 as const,
          homeServerIdentityId: descriptor.homeServerIdentityId,
          canonicalServerUrl: descriptor.canonicalServerUrl,
          applicationEndpointUrls: [],
          irohEndpointIds: ['a'.repeat(64)],
        },
        preferredTransport: 'iroh' as const,
        authority: 'trusted_enrollment' as const,
      }));
      const adoptDescriptorFn = vi.fn(async () => ({ profile: { id: 'iroh-home' } } as never));
      const useProfileFn = vi.fn(async (_profileId: string) => ({ id: 'iroh-home' } as never));
      const childCalls: string[][] = [];
      const order: string[] = [];

      await handleSetupCommand(['--home-descriptor-file', '/tmp/home.json', '--skip-daemon', '--skip-providers'], {
        readHomeDescriptorTextFn: async () => JSON.stringify(descriptor),
        resolveHomeTargetFn,
        resolveCurrentHomeTargetFn: resolveHomeTargetFn,
        adoptHomeDescriptorFn: adoptDescriptorFn,
        useHomeProfileFn: async (profileId) => {
          order.push(`focus:${profileId}`);
          return await useProfileFn(profileId);
        },
        readCredentialsFn: async () => null,
        readMachineRegistrationFn: async () => ({}),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async () => '',
        runHappyCliStepFn: async (argv) => {
          childCalls.push([...argv]);
          order.push(`child:${argv.join(' ')}`);
          return 0;
        },
      });

      expect(resolveHomeTargetFn).toHaveBeenCalledWith({ kind: 'descriptor', descriptor, authority: 'trusted_enrollment' });
      expect(adoptDescriptorFn).toHaveBeenCalledWith(expect.objectContaining({ descriptor, observation: 'exact', use: false }));
      expect(useProfileFn).toHaveBeenCalledWith('iroh-home');
      expect(childCalls).toEqual([['auth', 'login', '--wait-timeout', '300', '--no-daemon-start']]);
      expect(order).toEqual([
        'child:auth login --wait-timeout 300 --no-daemon-start',
        'focus:iroh-home',
      ]);
    });
  });

  it('keeps the previous active Home focused when descriptor authentication fails', async () => {
    await withTempDir('happier-setup-iroh-descriptor-auth-failure-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const descriptor: HomeConnectionDescriptorV1 = {
        v: 1,
        homeServerIdentityId: 'srv_failed_home',
        canonicalServerUrl: 'http://127.0.0.1:3005',
        revision: 1,
        endpoints: [{ kind: 'iroh', endpointId: 'b'.repeat(64) }],
      };
      const resolved = {
        profileId: null,
        homeServerIdentityId: descriptor.homeServerIdentityId,
        descriptor,
        canonicalAuthUrl: descriptor.canonicalServerUrl,
        applicationUrl: descriptor.canonicalServerUrl,
        webappUrl: 'https://app.happier.dev',
        credentialDestination: {
          v: 1 as const,
          homeServerIdentityId: descriptor.homeServerIdentityId,
          canonicalServerUrl: descriptor.canonicalServerUrl,
          applicationEndpointUrls: [],
          irohEndpointIds: ['b'.repeat(64)],
        },
        preferredTransport: 'iroh' as const,
        authority: 'trusted_enrollment' as const,
      };
      const useProfileFn = vi.fn(async () => ({ id: 'failed-home' } as never));

      await handleSetupCommand(['--home-descriptor-file', '/tmp/home.json', '--skip-daemon', '--skip-providers'], {
        readHomeDescriptorTextFn: async () => JSON.stringify(descriptor),
        resolveHomeTargetFn: async () => resolved,
        resolveCurrentHomeTargetFn: async () => resolved,
        adoptHomeDescriptorFn: async () => ({ profile: { id: 'failed-home' } } as never),
        useHomeProfileFn: useProfileFn,
        readCredentialsFn: async () => null,
        readMachineRegistrationFn: async () => ({}),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async () => '',
        runHappyCliStepFn: async () => 19,
      });

      expect(useProfileFn).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(19);
    });
  });

  it('falls back to direct exact-Home auth when a descriptor Home optional service is unavailable', async () => {
    await withTempDir('happier-setup-descriptor-service-fallback-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const descriptor: HomeConnectionDescriptorV1 = {
        v: 1,
        homeServerIdentityId: 'srv_exact_home',
        canonicalServerUrl: 'http://127.0.0.1:3005',
        revision: 1,
        endpoints: [{ kind: 'iroh', endpointId: 'b'.repeat(64) }],
      };
      const resolved = {
        profileId: null,
        homeServerIdentityId: descriptor.homeServerIdentityId,
        descriptor,
        canonicalAuthUrl: descriptor.canonicalServerUrl,
        applicationUrl: descriptor.canonicalServerUrl,
        webappUrl: 'https://app.happier.dev',
        credentialDestination: {
          v: 1 as const,
          homeServerIdentityId: descriptor.homeServerIdentityId,
          canonicalServerUrl: descriptor.canonicalServerUrl,
          applicationEndpointUrls: [],
          irohEndpointIds: ['b'.repeat(64)],
        },
        preferredTransport: 'iroh' as const,
        authority: 'trusted_enrollment' as const,
      };
      const accountServiceEntry = vi.fn(async () => ({ kind: 'account_service_unavailable' as const }));
      const childCalls: string[][] = [];
      const focused: string[] = [];

      await handleSetupCommand(['--home-descriptor-file', '/tmp/home.json', '--skip-daemon', '--skip-providers'], {
        readHomeDescriptorTextFn: async () => JSON.stringify(descriptor),
        resolveHomeTargetFn: async () => resolved,
        resolveCurrentHomeTargetFn: async () => resolved,
        adoptHomeDescriptorFn: async () => ({ profile: { id: 'exact-home' } } as never),
        useHomeProfileFn: async (profileId) => {
          focused.push(profileId);
          return { id: profileId } as never;
        },
        readCredentialsFn: async () => null,
        readMachineRegistrationFn: async () => ({}),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async () => '',
        runAccountServiceHomeEntryFn: accountServiceEntry,
        runHappyCliStepFn: async (argv) => {
          childCalls.push([...argv]);
          return 0;
        },
      });

      expect(accountServiceEntry).toHaveBeenCalledWith(expect.objectContaining({
        context: { kind: 'explicit', target: { kind: 'descriptor', descriptor, authority: 'trusted_enrollment' } },
      }));
      expect(childCalls).toEqual([['auth', 'login', '--wait-timeout', '300', '--no-daemon-start']]);
      expect(focused).toEqual(['exact-home']);
    });
  });

  it.each([
    { name: 'split', announced: 'https://split.home.example.test:9501', expectedAppPort: 9501 },
    { name: 'descriptor', announced: 'https://descriptor.home.example.test:9501', expectedAppPort: 9501, useDescriptor: true },
    { name: 'same-origin', expectedAppPort: 9499 },
    { name: 'invalid', announced: 'file:///not-an-app', expectedAppPort: 9499 },
    { name: 'explicit', announced: 'https://explicit.home.example.test:9501', explicit: 'https://explicit.home.example.test:9499', expectedAppPort: 9499 },
    { name: 'saved', announced: 'https://saved.home.example.test:9501', saved: 'https://saved.home.example.test:9502', expectedAppPort: 9502 },
    { name: 'legacy', announced: 'https://legacy.home.example.test:9501', saved: 'https://legacy.home.example.test:9499', expectedAppPort: 9499 },
  ])('prints the selected App approval address for setup ($name)', async ({ name, announced, explicit, saved, expectedAppPort, useDescriptor }) => {
    await withTempDir('happier-setup-app-address-', async (homeDir) => {
      const homeUrl = `https://${name}.home.example.test:9499`;
      const expectedApp = `https://${name}.home.example.test:${expectedAppPort}`;
      const descriptor: HomeConnectionDescriptorV1 = {
        v: 1, revision: 1, homeServerIdentityId: 'srv_app_address', canonicalServerUrl: homeUrl,
        endpoints: [{ kind: 'https', url: homeUrl }],
      };
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
      reloadConfiguration();
      const { getServerProfile, upsertServerProfileByUrl } = await import('@/server/serverProfiles');
      if (saved) await upsertServerProfileByUrl({ name, serverUrl: homeUrl, webappUrl: saved });
      const authEnv = createEnvKeyScope(['HAPPIER_AUTH_METHOD', 'HAPPIER_NO_BROWSER_OPEN', 'HAPPIER_TAILSCALE_AUTO_PUBLIC_URL']);
      authEnv.patch({ HAPPIER_AUTH_METHOD: 'web', HAPPIER_NO_BROWSER_OPEN: '1', HAPPIER_TAILSCALE_AUTO_PUBLIC_URL: '0' });
      vi.stubGlobal('fetch', async (input: string | URL | Request) => {
        if (String(input) !== `${homeUrl}/v1/features`) return new Response(null, { status: 404 });
        return Response.json({
          features: {},
          capabilities: {
            ...CURRENT_HOME_CAPABILITIES, server: { canonicalServerUrl: homeUrl, webappUrl: announced },
            serverIdentity: { serverIdentityId: descriptor.homeServerIdentityId },
          },
          homeConnectionDescriptor: descriptor,
          signInService: { v: 1, mode: 'self' },
        });
      });
      const app = Fastify();
      app.post('/v1/auth/request', async () => ({}));
      app.get('/v1/auth/request/status', async () => ({ status: 'not_found', declined: true }));
      const restoreAxios = installAxiosFastifyAdapter({ app, origin: homeUrl });
      const { handleAuthCommand } = await import('./auth');
      try {
        const { handleSetupCommand } = await importHandleSetupCommand();
        const targetArgs = useDescriptor ? ['--home-descriptor-file', 'home.json'] : ['--home-url', homeUrl];
        await handleSetupCommand([...targetArgs, ...(explicit ? ['--webapp-url', explicit] : []),
          '--skip-daemon', '--skip-providers'], {
          readHomeDescriptorTextFn: async () => JSON.stringify(descriptor),
          isInteractiveTerminalFn: () => true,
          promptInputFn: async () => 'd',
          runHappyCliStepFn: async ([command, ...args]) => {
            expect(command).toBe('auth');
            const childExited = new Error('Auth child exited');
            const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw childExited; });
            try {
              await handleAuthCommand(args);
              throw new Error('Expected the auth child to exit after decline');
            } catch (error) {
              if (error !== childExited) throw error;
              return Number(exit.mock.calls[0]?.[0]);
            } finally {
              exit.mockRestore();
            }
          },
        });

        const approvalAddress = output.logs.map(stripAnsi)
          .flatMap(line => line.match(/https:\/\/[^\s]+\/terminal\/connect(?=#)/u) ?? [])[0];
        expect(approvalAddress).toBe(`${expectedApp}/terminal/connect`);
        expect((await getServerProfile(homeUrl)).webappUrl).toBe(expectedApp);
        expect(process.exitCode).toBe(AUTHENTICATION_DECLINED_EXIT_CODE);
      } finally {
        restoreAxios();
        authEnv.restore();
        await app.close();
      }
    });
  });

  it('routes an explicit HTTPS Home through targeted service policy discovery before direct authentication', async () => {
    await withTempDir('happier-setup-targeted-https-service-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const accountServiceEntry = vi.fn(async () => ({ kind: 'direct_home_selected' as const }));

      await handleSetupCommand(['--home-url', 'https://home.example.test', '--skip-daemon', '--skip-providers'], {
        readCredentialsFn: async () => null,
        readMachineRegistrationFn: async () => ({}),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async () => '',
        runAccountServiceHomeEntryFn: accountServiceEntry,
        prepareServerSelectionFromArgsFn: async (args) => ({
          profileId: 'manual-home',
          rest: args.filter((value) => ![
            '--server-url',
            'https://home.example.test',
            '--persist',
          ].includes(value)),
        }),
        runHappyCliStepFn: async () => 1,
      });

      expect(accountServiceEntry).toHaveBeenCalledWith(expect.objectContaining({
        context: { kind: 'explicit', target: { kind: 'https_url', url: 'https://home.example.test' } },
      }));
    });
  });

  it.each([
    ['plan mode', ['plan', '--home-descriptor-file', '/tmp/home.json', '--skip-daemon', '--skip-providers']],
    ['explicit --yes', ['--home-descriptor-file', '/tmp/home.json', '--skip-daemon', '--skip-providers', '--yes']],
  ] as const)('admits %s before any targeted service probe or authentication', async (_label, args) => {
    await withTempDir('happier-setup-target-admission-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const descriptor: HomeConnectionDescriptorV1 = {
        v: 1,
        homeServerIdentityId: 'srv_admission_home',
        canonicalServerUrl: 'https://admission-home.example.test',
        revision: 1,
        endpoints: [{ kind: 'https', url: 'https://admission-home.example.test' }],
      };
      const fetchMock = vi.fn(async () => new Response(null, { status: 503 }));
      vi.stubGlobal('fetch', fetchMock);

      await handleSetupCommand([...args], {
        readHomeDescriptorTextFn: async () => JSON.stringify(descriptor),
        isInteractiveTerminalFn: () => false,
      });

      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it('keeps direct Home auth actionable before probing the optional service', async () => {
    await withTempDir('happier-setup-target-direct-baseline-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const descriptor: HomeConnectionDescriptorV1 = {
        v: 1,
        homeServerIdentityId: 'srv_direct_home',
        canonicalServerUrl: 'https://direct-home.example.test',
        revision: 1,
        endpoints: [{ kind: 'https', url: 'https://direct-home.example.test' }],
      };
      const serviceUrl = 'https://accounts.direct-home.example.test';
      const prompts: string[] = [];
      const childCalls: string[][] = [];
      const fetchMock = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url === `${descriptor.canonicalServerUrl}/v1/features`) {
          return Response.json({
            features: {},
            capabilities: {
              server: { canonicalServerUrl: descriptor.canonicalServerUrl },
              ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: descriptor.homeServerIdentityId },
            },
            homeConnectionDescriptor: descriptor,
            signInService: { v: 1, mode: 'external', endpoint: serviceUrl, expectedServerIdentityId: 'srv_direct_service' },
          });
        }
        if (url === `${serviceUrl}/v1/features`) throw new Error('Optional service was contacted before it was chosen');
        return new Response(null, { status: 404 });
      });
      vi.stubGlobal('fetch', fetchMock);

      await handleSetupCommand(
        ['--home-descriptor-file', '/tmp/home.json', '--skip-daemon', '--skip-providers'],
        {
          readHomeDescriptorTextFn: async () => JSON.stringify(descriptor),
          readCredentialsFn: async () => null,
          readMachineRegistrationFn: async () => ({}),
          isInteractiveTerminalFn: () => true,
          promptInputFn: async (prompt) => {
            prompts.push(stripAnsi(prompt));
            if (prompt.includes('How would you like to continue?')) return 'd';
            return '';
          },
          runHappyCliStepFn: async (argv) => {
            childCalls.push([...argv]);
            return argv[0] === 'auth' ? 1 : 0;
          },
        },
      );

      const methodPrompt = prompts.find((prompt) => prompt.includes('How would you like to continue?')) ?? '';
      expect(methodPrompt).toContain('Sign in directly to this Home');
      expect(methodPrompt).toContain('Use the recommended sign-in service');
      expect(methodPrompt.indexOf('Sign in directly to this Home')).toBeLessThan(methodPrompt.indexOf('Use the recommended sign-in service'));
      expect(fetchMock.mock.calls.some(([input]) => String(input).startsWith(serviceUrl))).toBe(false);
      expect(childCalls).toEqual([['auth', 'login', '--wait-timeout', '300', '--no-daemon-start']]);
    });
  });

  it.each([
    { host: '10.200.95.2', signup: 'open', answer: 'received', recoverFromService: false },
    { host: 'personal-home.private-tailnet.ts.net', signup: 'open', answer: 'received', recoverFromService: false },
    { host: '10.200.95.2', signup: 'open', answer: 'received', recoverFromService: true },
    { host: '10.200.95.3', signup: 'open', answer: 'received', recoverFromService: false, ownAddress: 'http://own-name.private-tailnet.ts.net:3005' },
    { host: '10.200.95.2', signup: 'open', answer: 'lost', recoverFromService: false },
    { host: '10.200.95.2', signup: 'open', answer: 'unavailable', recoverFromService: false },
    { host: '10.200.95.2', signup: 'closed', answer: 'received', recoverFromService: false },
    { host: '10.200.95.2', signup: 'plain', answer: 'received', recoverFromService: false },
    { host: 'public-home.example.test', signup: 'open', answer: 'received', recoverFromService: false },
  ] as const)('creates a key only at an eligible private Home ($host, $signup, answer: $answer, service recovery: $recoverFromService, own address: $ownAddress)', async ({ host, signup, answer, recoverFromService, ...row }) => {
    await withTempDir('happier-setup-http-home-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const homeUrl = `http://${host}:3005`;
      const canonicalServerUrl = row.ownAddress ?? homeUrl;
      const serverIdentityId = 'srv_private_home';
      const descriptor: HomeConnectionDescriptorV1 = {
        v: 1, homeServerIdentityId: serverIdentityId, canonicalServerUrl, revision: 1,
        endpoints: [{ kind: 'https', url: homeUrl }],
      };
      const features = {
        features: {},
        capabilities: {
          ...CURRENT_HOME_CAPABILITIES,
          server: { canonicalServerUrl },
          serverIdentity: { serverIdentityId },
        },
        homeConnectionDescriptor: descriptor,
        signInService: { v: 1, mode: 'self' },
      };
      const app = Fastify();
      const prompts: string[] = [];
      const accounts = new Set<string>();
      const requests: string[] = [];
      const childCalls: string[][] = [];
      let creationRequests = 0;
      let machineRegistrations = 0;
      const tokenFor = (sid: string) => `header.${Buffer.from(JSON.stringify({
        sub: 'account-1', sid, tokenEpoch: 0, provenance: { v: 1, kind: 'account', authority: 'present_user' },
      })).toString('base64url')}.signature`;
      const provisionToken = tokenFor('provision');
      const recoveryToken = tokenFor('recovery');
      const enrollmentToken = tokenFor('enrollment');
      const retiredTokens: string[] = [];
      const signInService = { v: 1, mode: 'self' };
      const login = { kind: 'authenticate', methodId: 'key_challenge', origin: 'home', action: 'login', mode: 'keyed',
        presentation: { displayName: 'Account key' } };
      app.get('/v1/features', async () => features);
      app.get('/v1/features/authenticated', async () => features);
      app.post('/v1/auth/entry', async (request) => {
        expect(request.body).toEqual({ v: 1, scope: { kind: 'home' } });
        return { v: 1, state: 'ready', scope: { kind: 'home' }, signInService, autoRedirect: null,
          actions: signup === 'closed' ? [login] : [login, { ...login, action: 'provision',
            recommendedProvisionMode: signup === 'plain' ? 'plain' : 'e2ee' }] };
      });
      const challenges = new Map<string, {
        challengeId: string; nonce: string; audience: { origin: string; serverIdentityId: string };
        issuedAt: string; expiresAt: string; expectedAccountId?: string;
      }>();
      let issued = 0;
      app.post<{ Body: { expectedAccountId?: string } }>('/v1/auth/challenge', async (request) => {
        const challengeId = `key-challenge-${++issued}`;
        const challenge = { challengeId, nonce: 'bm9uY2U', audience: { origin: canonicalServerUrl, serverIdentityId },
          issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() };
        challenges.set(challengeId, { ...challenge, ...request.body });
        return challenge;
      });
      app.post('/v1/auth', async (request, reply) => {
        const proof = KeyChallengeV2AuthRequestSchema.parse(request.body);
        const challenge = challenges.get(proof.challengeId)!;
        expect(challenges.delete(proof.challengeId)).toBe(true);
        // Model a new Home Account that has no post-quantum enrollment yet.
        if (proof.proofSuite !== 'ed25519') return reply.code(401).send({ error: 'Invalid signature' });
        const publicKey = Buffer.from(proof.publicKey, 'base64');
        expect(tweetnacl.sign.detached.verify(createKeyChallengeProofSigningInputV3({
          proofSuite: 'ed25519', purpose: 'account', credentialKind: 'account', locator: publicKey,
          challenge: { ...challenge, ...(proof.requireExistingAccount ? { requireExistingAccount: true } : {}) },
        }), Buffer.from(proof.signature, 'base64'), publicKey)).toBe(true);
        if (proof.requireExistingAccount) {
          expect(accounts.has(proof.publicKey)).toBe(true);
          expect(output.logs.filter(line => line.startsWith('Account recovery key: ')).length).toBe(1);
          return { success: true, token: recoveryToken };
        }
        if (challenge.expectedAccountId === 'account-1') {
          expect(accounts.has(proof.publicKey)).toBe(true);
          return { success: true, token: enrollmentToken };
        }
        creationRequests++;
        expect(verifyAccountContentKeyBindingV1({
          accountSigningPublicKey: publicKey,
          contentPublicKey: Buffer.from(proof.contentPublicKey ?? '', 'base64'),
          signature: Buffer.from(proof.contentPublicKeySig ?? '', 'base64'),
        }) !== null).toBe(true);
        accounts.add(proof.publicKey);
        if (answer === 'unavailable') return reply.code(503).send({ error: 'unavailable' });
        return { success: true, token: provisionToken };
      });
      let currentness = createAccountEncryptionCurrentnessFixture({
        mode: 'e2ee', pqEnrollmentAvailable: true,
        recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' },
      });
      app.get('/v1/account/encryption/currentness', async () => currentness);
      app.patch('/v1/account/encryption', async request => {
        expect(request.headers.authorization === `Bearer ${enrollmentToken}`).toBe(true);
        const body = AccountPqEnrollmentMutationRequestV1Schema.parse(request.body);
        const facts = { homeId: serverIdentityId, accountId: 'account-1', predecessorInstallations: [],
          ed25519Pk: Buffer.from([...accounts][0]!, 'base64').toString('base64url') };
        if (body.operation === 'prepare_pq_enrollment') return { status: 'ready', ...facts };
        if (body.operation !== 'enroll_pq') throw new Error(`Unexpected enrollment: ${body.operation}`);
        const { mlDsa65Pk, xWingDraft11Pk, incumbentSignature, possessionSignature } = body;
        const enrollment = { binding: { v: 1 as const, ...facts, mlDsa65Pk, xWingDraft11Pk },
          incumbentSignature, possessionSignature };
        currentness = createAccountEncryptionCurrentnessFixture({
          mode: 'e2ee', signedXWingRecipient: enrollment, recipientEd25519Pk: facts.ed25519Pk,
        });
        return { status: 'enrolled', enrollment };
      });
      app.get('/v1/account/encryption', async () => ({ mode: 'e2ee', updatedAt: 1 }));
      app.post('/v1/account/sign-ins/logout', async request => {
        retiredTokens.push(request.headers.authorization ?? '');
        return { status: 'signed_out' };
      });
      app.post('/v1/machines', async (request) => {
        machineRegistrations++;
        const body = request.body as { id: string; metadata: string; dataEncryptionKey: string };
        return { machine: { id: body.id, metadata: body.metadata, metadataVersion: 1,
          daemonState: null, daemonStateVersion: 0, dataEncryptionKey: body.dataEncryptionKey } };
      });
      app.addHook('onRequest', async request => { requests.push(request.routeOptions.url ?? request.url); });
      const restoreAxios = installAxiosFastifyAdapter({ app, origin: homeUrl });
      if (answer === 'lost') {
        const inject = axios.getAdapter(axios.defaults.adapter);
        axios.defaults.adapter = async config => {
          const response = await inject(config);
          if (response.data?.token === provisionToken) {
            throw new AxiosError('The connection closed before the Home response arrived.', AxiosError.ERR_NETWORK, config);
          }
          return response;
        };
      }
      const nativeFetch = globalThis.fetch;
      vi.stubGlobal('fetch', async (...[input, init]: Parameters<typeof nativeFetch>) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        if (url.protocol === 'data:') return await nativeFetch(input, init);
        if (url.origin !== homeUrl) return new Response(null, { status: 404 });
        const response = await app.inject({ method: request.method as 'GET' | 'POST', url: url.pathname,
          headers: Object.fromEntries(request.headers), ...(request.body ? { payload: await request.text() } : {}) });
        return new Response(response.payload, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
      });
      const notice = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const debug = vi.spyOn(logger, 'debug');
      const logWrites = vi.spyOn(BufferedFileAppender.prototype, 'append');
      try {
        const enterAddress = host === '10.200.95.2' && signup === 'open' && answer === 'received';
        try {
          await handleSetupCommand([...(enterAddress ? [] : ['--home-url', homeUrl]), '--skip-providers', '--skip-daemon'], {
            readCredentialsFn: async () => null,
            readMachineRegistrationFn: async () => ({}),
            isInteractiveTerminalFn: () => true,
            promptInputFn: async prompt => {
              prompts.push(prompt);
              if (prompt.includes('New here? Create an account key')) return 'n';
              if (prompt.includes('How will you connect to the Home?')) return 'h';
              if (prompt === 'Home address: ') return homeUrl;
              if (prompt.includes('How would you like to set up this computer?')) return recoverFromService ? 'f' : 'e';
              if (prompt.includes('Connect to an existing Home')) return 'h';
              return 'd';
            },
            runHappyCliStepFn: async argv => { childCalls.push([...argv]); return 1; },
          });
        } catch (error) {
          if (host !== 'public-home.example.test') throw error;
          expect(error).toBeInstanceOf(HomeTargetResolutionError);
          expect(error).toMatchObject({ code: 'invalid_target' });
        }
        const offered = prompts.some(prompt => prompt.includes('New here? Create an account key'));
        if (host === 'public-home.example.test') {
          expect(requests).toEqual([]);
          expect(offered).toBe(false);
          expect(childCalls).toEqual([]);
          return;
        }
        if (signup !== 'open') {
          expect(offered).toBe(false);
          expect(accounts.size).toBe(0);
          expect(creationRequests).toBe(0);
          expect(childCalls).toEqual([['auth', 'login', '--wait-timeout', '300', '--no-daemon-start']]);
          return;
        }
        expect(offered, JSON.stringify({
          requests, choices: prompts.map(prompt => stripAnsi(prompt).match(/How[^\n]*\?|Home address: /u)?.[0] ?? null),
        })).toBe(true);
        expect(notice.mock.calls).toContainEqual(["This address isn't encrypted. Others in this network could read along, including your sign-in."]);
        expect(accounts.size).toBe(1);
        expect(creationRequests).toBe(1);
        const failurePhase = notice.mock.calls.flat().map(String)
          .find(line => line.startsWith('Recovery-key login failed'))?.match(/^Recovery-key login failed during [a-z_]+/u)?.[0];
        expect(machineRegistrations, JSON.stringify({ requests, failurePhase })).toBe(1);
        expect(retiredTokens.includes(`Bearer ${recoveryToken}`)).toBe(false);
        expect(retiredTokens.includes(`Bearer ${provisionToken}`)).toBe(answer === 'received');
        expect(childCalls).toEqual([]);
        expect(output.logs.some(line => line.includes('Setup complete.'))).toBe(true);
        const keys = output.logs.filter(line => line.startsWith('Account recovery key: '));
        expect(keys.length).toBe(1);
        const key = keys[0]!.slice('Account recovery key: '.length);
        const parsed = parseRecoveryKey(key);
        expect(parsed.ok).toBe(true);
        if (parsed.ok) {
          const keyPair = tweetnacl.sign.keyPair.fromSeed(parsed.bytes);
          try {
            expect(accounts.has(Buffer.from(keyPair.publicKey).toString('base64'))).toBe(true);
          } finally {
            keyPair.secretKey.fill(0);
            parsed.bytes.fill(0);
          }
        }
        expect([...debug.mock.calls, ...logWrites.mock.calls].some(call => JSON.stringify(call).includes(key))).toBe(false);
      } finally {
        logWrites.mockRestore();
        debug.mockRestore();
        notice.mockRestore();
        restoreAxios();
        await app.close();
      }
    });
  });

  it('keeps the previous active Home focused when saved HTTPS Home authentication fails', async () => {
    await withTempDir('happier-setup-saved-home-auth-failure-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const useProfileFn = vi.fn(async () => ({ id: 'candidate-home' } as never));

      await handleSetupCommand(['--home-url', 'https://candidate.example.test', '--skip-daemon', '--skip-providers'], {
        prepareServerSelectionFromArgsFn: async () => ({
          rest: ['--skip-daemon', '--skip-providers'],
          profileId: 'candidate-home',
        }),
        resolveCurrentHomeTargetFn: async () => ({
          profileId: 'candidate-home',
          homeServerIdentityId: null,
          descriptor: null,
          canonicalAuthUrl: 'https://candidate.example.test',
          applicationUrl: 'https://candidate.example.test',
          webappUrl: 'https://candidate.example.test',
          credentialDestination: null,
          preferredTransport: 'https',
          authority: 'manual_url',
        }),
        useHomeProfileFn: useProfileFn,
        readCredentialsFn: async () => null,
        readMachineRegistrationFn: async () => ({}),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async () => '',
        runHappyCliStepFn: async () => 23,
      });

      expect(useProfileFn).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(23);
    });
  });

  it('stops setup after a cancelled auth child without focusing the target or starting service/providers', async () => {
    await withTempDir('happier-setup-auth-cancel-incomplete-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const useProfileFn = vi.fn(async () => ({ id: 'candidate-home' } as never));
      const calls: string[][] = [];
      const writeDefaultManagedReleaseChannelFn = vi.fn(async () => ({
        releaseChannel: 'preview' as const,
        statePath: `${homeDir}/default-cli-release-channel.json`,
      }));
      const syncInstalledFirstPartyShimsFn = vi.fn(async (): Promise<SyncInstalledFirstPartyShimsResult> => ({
        shimPaths: [`${homeDir}/bin/happier`],
      }));

      await handleSetupCommand(['--home-url', 'https://candidate.example.test'], {
        prepareServerSelectionFromArgsFn: async () => ({ rest: [], profileId: 'candidate-home' }),
        resolveCurrentHomeTargetFn: async () => ({
          profileId: 'candidate-home',
          homeServerIdentityId: null,
          descriptor: null,
          canonicalAuthUrl: 'https://candidate.example.test',
          applicationUrl: 'https://candidate.example.test',
          webappUrl: 'https://candidate.example.test',
          credentialDestination: null,
          preferredTransport: 'https',
          authority: 'manual_url',
        }),
        useHomeProfileFn: useProfileFn,
        readCredentialsFn: async () => null,
        readMachineRegistrationFn: async () => ({}),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async () => 'y',
        runAccountServiceHomeEntryFn: async () => ({ kind: 'direct_home_selected' }),
        isUserServiceManagerAvailableFn: () => true,
        readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance({
          targetReleaseChannel: 'preview',
          currentDefaultReleaseChannel: 'stable',
          shouldOfferDefaultReleaseChannelSwitch: true,
        }),
        writeDefaultManagedReleaseChannelFn,
        syncInstalledFirstPartyShimsFn,
        runHappyCliStepFn: async (argv) => {
          calls.push([...argv]);
          return argv[0] === 'auth' ? 1 : 0;
        },
      });

      expect(calls).toEqual([['auth', 'login', '--wait-timeout', '300', '--no-daemon-start']]);
      expect(writeDefaultManagedReleaseChannelFn).not.toHaveBeenCalled();
      expect(syncInstalledFirstPartyShimsFn).not.toHaveBeenCalled();
      expect(useProfileFn).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(1);
      expect(stripAnsi(output.logs.join('\n'))).not.toContain('Setup complete.');
    });
  });

  it('authenticates before installing and starting the background service', async () => {
    await withTempDir('happier-setup-auth-before-service-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const calls: string[] = [];
      const writeDefaultManagedReleaseChannelFn = vi.fn(async () => {
        calls.push('write release channel');
        return {
          releaseChannel: 'preview' as const,
          statePath: `${homeDir}/default-cli-release-channel.json`,
        };
      });
      const syncInstalledFirstPartyShimsFn = vi.fn(async (): Promise<SyncInstalledFirstPartyShimsResult> => {
        calls.push('sync shims');
        return { shimPaths: [`${homeDir}/bin/happier`] };
      });

      await handleSetupCommand(['--home-url', 'https://candidate.example.test', '--skip-providers'], {
        prepareServerSelectionFromArgsFn: async () => ({ rest: ['--skip-providers'], profileId: 'candidate-home' }),
        resolveCurrentHomeTargetFn: async () => ({
          profileId: 'candidate-home',
          homeServerIdentityId: null,
          descriptor: null,
          canonicalAuthUrl: 'https://candidate.example.test',
          applicationUrl: 'https://candidate.example.test',
          webappUrl: 'https://candidate.example.test',
          credentialDestination: null,
          preferredTransport: 'https',
          authority: 'manual_url',
        }),
        useHomeProfileFn: async (profileId) => {
          calls.push('focus Home');
          return { id: profileId } as never;
        },
        readCredentialsFn: async () => null,
        readMachineRegistrationFn: async () => ({}),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async () => 'y',
        runAccountServiceHomeEntryFn: async () => ({ kind: 'direct_home_selected' }),
        isUserServiceManagerAvailableFn: () => true,
        readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance({
          targetReleaseChannel: 'preview',
          currentDefaultReleaseChannel: 'stable',
          shouldOfferDefaultReleaseChannelSwitch: true,
        }),
        writeDefaultManagedReleaseChannelFn,
        syncInstalledFirstPartyShimsFn,
        runHappyCliStepFn: async (argv) => {
          calls.push(argv.join(' '));
          return 0;
        },
      });

      expect(calls).toEqual([
        'auth login --wait-timeout 300 --no-daemon-start',
        'focus Home',
        'write release channel',
        'sync shims',
        'service install',
        'service start',
      ]);
    });
  });

  it('rejects a missing descriptor value before selecting or authenticating', async () => {
    const { handleSetupCommand } = await importHandleSetupCommand();
    const select = vi.fn(async (args: string[]) => args);
    const child = vi.fn(async () => 0);

    await expect(handleSetupCommand(['--home-descriptor-file'], {
      applyServerSelectionFromArgs: select,
      isInteractiveTerminalFn: () => true,
      runHappyCliStepFn: child,
    })).rejects.toThrow('Missing value for --home-descriptor-file');

    expect(select).not.toHaveBeenCalled();
    expect(child).not.toHaveBeenCalled();
  });

  it('rejects competing descriptor and saved-Home targets before mutation', async () => {
    const { handleSetupCommand } = await importHandleSetupCommand();
    const select = vi.fn(async (args: string[]) => args);
    const child = vi.fn(async () => 0);

    await expect(handleSetupCommand(['--home-descriptor-file', '/tmp/home.json', '--home', 'saved-home'], {
      applyServerSelectionFromArgs: select,
      isInteractiveTerminalFn: () => true,
      runHappyCliStepFn: child,
    })).rejects.toThrow('Use only one explicit Home target');

    expect(select).not.toHaveBeenCalled();
    expect(child).not.toHaveBeenCalled();
  });

  it('offers Personal Home creation before Account Service discovery and delegates it to home create', async () => {
    await withTempDir('happier-setup-create-delegation-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const calls: string[][] = [];
      const prompts: string[] = [];
      const accountServiceEntry = vi.fn(async () => ({ kind: 'account_connected_no_homes' as const }));

      await handleSetupCommand(['--skip-providers'], {
        readCredentialsFn: async () => null,
        readMachineRegistrationFn: async () => ({}),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async (prompt) => {
          prompts.push(prompt);
          if (prompt.includes('Run setup now?')) return '';
          if (prompt.includes('How would you like to set up this computer?')) return 'c';
          return '';
        },
        runAccountServiceHomeEntryFn: accountServiceEntry,
        runHappyCliStepFn: async (argv) => { calls.push([...argv]); return 0; },
      });

      expect(calls).toEqual([['home', 'create']]);
      expect(calls.flat()).not.toContain('relay');
      expect(accountServiceEntry).not.toHaveBeenCalled();
      expect(stripAnsi(prompts.join('\n'))).toContain('How would you like to set up this computer?');
      expect(stripAnsi(prompts.join('\n'))).not.toContain('Create a Personal Home on this computer now?');
    });
  });

  it.each(['missing', 'unreadable'] as const)('starts with a Home on this computer with no build default and %s sign-in storage', async (storage) => {
    await withTempDir('happier-setup-own-home-first-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_BUILD_DEFAULT_PROFILE_JSON: undefined });
      if (storage === 'unreadable') {
        const path = resolveCliAccountServiceSessionRecordPath(homeDir);
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        await writeFile(path, '{', { mode: 0o600 });
      }
      const { handleSetupCommand } = await importHandleSetupCommand();
      const calls: string[][] = [];
      const prompts: string[] = [];
      const accountServiceEntry = vi.fn(async () => ({ kind: 'account_connected_no_homes' as const }));

      await handleSetupCommand(['--skip-providers'], {
        readCredentialsFn: async () => null,
        readMachineRegistrationFn: async () => ({}),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async (prompt) => { prompts.push(stripAnsi(prompt)); return ''; },
        runAccountServiceHomeEntryFn: accountServiceEntry,
        runHappyCliStepFn: async (argv) => { calls.push([...argv]); return 0; },
      });

      expect(calls).toEqual([['home', 'create']]);
      expect(accountServiceEntry).not.toHaveBeenCalled();
      expect(prompts.join('\n')).not.toContain('linked Homes');
    });
  });

  it('offers a saved Home before discovery and routes it through the existing selection owner', async () => {
    await withTempDir('happier-setup-saved-home-choice-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const prompts: string[] = [];
      const preparedSelections: string[][] = [];
      const accountServiceEntry = vi.fn(async () => ({ kind: 'account_connected_no_homes' as const }));

      await handleSetupCommand(['--skip-daemon', '--skip-providers'], {
        readCredentialsFn: async () => null,
        readMachineRegistrationFn: async () => ({}),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async (prompt) => {
          prompts.push(prompt);
          if (prompt.includes('How would you like to set up this computer?')) return 'e';
          if (prompt.includes('How will you connect to the Home?')) return 's';
          if (prompt.includes('Saved Home name')) return 'studio';
          if (prompt.includes('Run setup now?')) return '';
          return '';
        },
        prepareServerSelectionFromArgsFn: async (selectionArgs) => {
          preparedSelections.push([...selectionArgs]);
          return { rest: ['--skip-daemon', '--skip-providers'], profileId: 'studio' };
        },
        runAccountServiceHomeEntryFn: accountServiceEntry,
        runHappyCliStepFn: async () => 1,
      });

      expect(preparedSelections).toEqual([['--server', 'studio', '--skip-daemon', '--skip-providers']]);
      expect(accountServiceEntry).toHaveBeenCalledWith(expect.objectContaining({
        context: {
          kind: 'selected',
          target: { kind: 'saved_profile', profileRef: 'studio' },
        },
      }));
      expect(stripAnsi(prompts.join('\n'))).toContain('How will you connect to the Home?');
      expect(stripAnsi(prompts.join('\n'))).not.toMatch(/now\? \[Y\/n\]/u);
    });
  });

  it('routes an interactively chosen descriptor through the existing descriptor owners', async () => {
    await withTempDir('happier-setup-descriptor-choice-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const descriptor: HomeConnectionDescriptorV1 = {
        v: 1,
        homeServerIdentityId: 'srv_prompted_iroh_home',
        canonicalServerUrl: 'http://127.0.0.1:3005',
        revision: 1,
        endpoints: [{ kind: 'iroh', endpointId: 'b'.repeat(64) }],
      };
      const readDescriptor = vi.fn(async () => JSON.stringify(descriptor));
      const resolveHomeTarget = vi.fn(async () => ({
        descriptor,
        canonicalAuthUrl: descriptor.canonicalServerUrl,
        webappUrl: 'https://app.happier.dev',
      } as never));
      const adoptDescriptor = vi.fn(async () => ({ profile: { id: 'prompted-iroh-home' } } as never));
      const applyResolvedSelection = vi.fn(async () => ({ profileId: null }));

      await handleSetupCommand(['--skip-daemon', '--skip-providers'], {
        readCredentialsFn: async () => null,
        readMachineRegistrationFn: async () => ({}),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async (prompt) => {
          if (prompt.includes('How would you like to set up this computer?')) return 'e';
          if (prompt.includes('How will you connect to the Home?')) return 'd';
          if (prompt.includes('Home descriptor file')) return '/tmp/home.json';
          return '';
        },
        readHomeDescriptorTextFn: readDescriptor,
        resolveHomeTargetFn: resolveHomeTarget,
        adoptHomeDescriptorFn: adoptDescriptor,
        applyResolvedServerSelectionNonFocusingFn: applyResolvedSelection,
        runHappyCliStepFn: async () => 1,
      });

      expect(readDescriptor).toHaveBeenCalledWith('/tmp/home.json');
      expect(resolveHomeTarget).toHaveBeenCalledWith({ kind: 'descriptor', descriptor, authority: 'trusted_enrollment' });
      expect(adoptDescriptor).toHaveBeenCalledWith(expect.objectContaining({ descriptor, use: false }));
      expect(applyResolvedSelection).toHaveBeenCalledOnce();
    });
  });

  it('keeps create and connect recovery after linked-Home discovery returns empty', async () => {
    await withTempDir('happier-setup-empty-discovery-recovery-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const calls: string[][] = [];

      await handleSetupCommand(['--skip-providers'], {
        readCredentialsFn: async () => null,
        readMachineRegistrationFn: async () => ({}),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async (prompt) => {
          if (prompt.includes('How would you like to set up this computer?')) return 'f';
          if (prompt.includes('No linked Homes')) return 'c';
          return '';
        },
        runAccountServiceHomeEntryFn: async () => ({ kind: 'account_connected_no_homes' }),
        runHappyCliStepFn: async (argv) => { calls.push([...argv]); return 0; },
      });

      expect(calls).toEqual([['home', 'create']]);
    });
  });

  it.each([
    ['key_required', 'account key'],
    ['account-not-found', 'uses this account key'],
    ['update_required', 'cannot complete sign-in'],
    ['identity_mismatch', 'different identity'],
    ['destination_mismatch', 'different destination'],
    ['timed_out', 'timed out'],
    ['failed', 'did not complete'],
    ['account_mode_downgrade_unverified', 'Ask whoever runs this sign-in service'],
  ] as const)('offers Home actions instead of a dead end for the %s sign-in-service outcome', async (kind, sentence) => {
    await withTempDir(`happier-setup-typed-outcome-${kind}-`, async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const prompts: string[] = [];
      const calls: string[][] = [];

      await handleSetupCommand(['--skip-providers'], {
        readCredentialsFn: async () => null,
        readMachineRegistrationFn: async () => ({}),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async (prompt) => {
          prompts.push(stripAnsi(prompt));
          if (prompt.includes('How would you like to set up this computer?')) return 'f';
          if (stripAnsi(prompt).includes(sentence)) return 'c';
          return '';
        },
        runAccountServiceHomeEntryFn: async () => {
          if (kind === 'account_mode_downgrade_unverified') {
            const { CliAccountModeDowngradeUnverifiedError } = await import('@/api/client/accountModeAdmission');
            throw new CliAccountModeDowngradeUnverifiedError('account_service');
          }
          if (kind === 'key_required') {
            return { kind, service: { endpoint: 'https://accounts.example.test', expectedServerIdentityId: 'srv_accounts' } };
          }
          return { kind };
        },
        runHappyCliStepFn: async (argv) => { calls.push([...argv]); return 0; },
      });

      const rendered = stripAnsi(output.logs.join('\n'));
      expect(prompts.join('\n')).toContain(sentence);
      if (kind === 'key_required') expect(prompts.join('\n').replace(/\s+/gu, ' ')).toContain('auth service use https://accounts.example.test');
      expect(prompts.join('\n')).toContain('Create a Personal Home on this computer');
      expect(rendered).not.toContain('Setup could not enter a Home.');
      expect(calls).toEqual([['home', 'create']]);
    });
  });

  it('offers the dual-role Cloud Home in the no-Homes state and retargets it directly', async () => {
    await withTempDir('happier-setup-available-cloud-home-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://old-home.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const prompts: string[] = [];
      const preparedSelections: string[][] = [];
      const entry = vi.fn(async () => ({
        kind: 'account_connected_no_homes' as const,
        availableHome: { canonicalServerUrl: 'https://api.happier.dev' },
      }));

      await handleSetupCommand(['--skip-daemon', '--skip-providers'], {
        readCredentialsFn: async () => null,
        readMachineRegistrationFn: async () => ({}),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async (prompt) => {
          prompts.push(stripAnsi(prompt));
          if (prompt.includes('How would you like to set up this computer?')) return 'f';
          if (stripAnsi(prompt).includes('No linked Homes')) return 'u';
          return '';
        },
        prepareServerSelectionFromArgsFn: async (selectionArgs) => {
          preparedSelections.push([...selectionArgs]);
          // The real selection saves the Home it answers with.
          const { addServerProfile } = await import('@/server/serverProfiles');
          const saved = await addServerProfile({
            name: 'Cloud Home', serverUrl: 'https://api.happier.dev', webappUrl: 'https://cloud.happier.dev', use: false,
          });
          return { rest: ['--skip-daemon', '--skip-providers'], profileId: saved.id };
        },
        runAccountServiceHomeEntryFn: entry,
        runHappyCliStepFn: async () => 0,
      });

      expect(prompts.join('\n')).toContain('Use an available Cloud Home');
      expect(entry).toHaveBeenCalledOnce();
      expect(preparedSelections.some((args) => args.includes('https://api.happier.dev'))).toBe(true);
    });
  });

  it('reports selected-Home adoption failure and exits nonzero without continuing setup', async () => {
    await withTempDir('happier-setup-selected-adoption-failure-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const childSteps = vi.fn(async () => 0);
      const prompts: string[] = [];

      await handleSetupCommand(['--skip-providers'], {
        readCredentialsFn: async () => null,
        readMachineRegistrationFn: async () => ({}),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async (prompt) => {
          prompts.push(stripAnsi(prompt));
          if (prompt.includes('How would you like to set up this computer?')) return 'f';
          if (prompt.includes('You can still connect directly')) return 'x';
          return '';
        },
        runAccountServiceHomeEntryFn: async () => ({
          kind: 'failure',
          stage: 'refresh',
          homeServerIdentityId: 'srv_failed_home',
          homeCredentialCommitted: false,
          recovery: 'retry_stage',
        }),
        runHappyCliStepFn: childSteps,
      });

      expect(prompts.some((prompt) => prompt.includes('Sign-in service setup did not complete'))).toBe(true);
      expect(stripAnsi(output.logs.join('\n'))).not.toContain('Setup complete.');
      expect(childSteps).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(1);
    });
  });

  it('reports non-selected Home adoption failures while keeping selected-Home setup successful', async () => {
    await withTempDir('happier-setup-partial-directory-adoption-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();

      await handleSetupCommand(['--skip-daemon', '--skip-providers'], {
        readCredentialsFn: async () => null,
        readMachineRegistrationFn: async () => ({}),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async (prompt) => prompt.includes('How would you like to set up this computer?') ? 'f' : '',
        runAccountServiceHomeEntryFn: async (input) => {
          const result = await completeAccountServiceHomeEntry(input);
          return result.kind === 'home_entered'
            ? {
                ...result,
                directoryAdoptionFailures: [{ homeServerIdentityId: 'srv_other_home', label: 'Other Home' }],
              }
            : result;
        },
        isUserServiceManagerAvailableFn: () => true,
        readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance(),
        runHappyCliStepFn: async () => 0,
        listInstalledAgentIdsFn: async () => ['claude'],
      });

      const text = stripAnsi(output.logs.join('\n'));
      expect(text).toContain('Setup complete.');
      expect(text).toContain('Other Home');
      expect(text).toContain('could not be added');
      expect(process.exitCode ?? 0).toBe(0);
    });
  });

  it('offers a bounded retry when Account Service setup returns a recoverable failure', async () => {
    await withTempDir('happier-setup-account-service-recoverable-failure-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      let accountServiceInput: CliAccountServiceSetupEntryInput | null = null;
      const retry = vi.fn(async () => await completeAccountServiceHomeEntry(accountServiceInput!, {
        homeServerIdentityId: 'srv_home_studio',
        profileId: 'studio',
        selection: 'preferred',
      }));
      const accountServiceEntry = vi.fn(async (input: CliAccountServiceSetupEntryInput) => {
        accountServiceInput = input;
        return {
          kind: 'failure' as const,
          stage: 'enter' as const,
          homeCredentialCommitted: false,
          recovery: 'retry_stage' as const,
          retry,
        };
      });
      const prompts: string[] = [];

      await handleSetupCommand(['--skip-daemon', '--skip-providers'], {
        readCredentialsFn: async () => null,
        readMachineRegistrationFn: async () => ({}),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async (prompt) => {
          prompts.push(prompt);
          if (prompt.includes('How would you like to set up this computer?')) return 'f';
          if (prompt.includes('Retry')) return 'r';
          return '';
        },
        runAccountServiceHomeEntryFn: accountServiceEntry,
        runHappyCliStepFn: async () => 0,
      });

      expect(retry).toHaveBeenCalledOnce();
      expect(stripAnsi(prompts.join('\n'))).toContain('Retry');
      expect(stripAnsi(output.logs.join('\n'))).not.toContain('Setup could not enter a Home.');
    });
  });

  it('keeps an Account Service failure without a retry recoverable through direct Home choices', async () => {
    await withTempDir('happier-setup-account-service-failure-fallback-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const calls: string[][] = [];

      await handleSetupCommand(['--skip-providers'], {
        readCredentialsFn: async () => null,
        readMachineRegistrationFn: async () => ({}),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async (prompt) => {
          if (prompt.includes('How would you like to set up this computer?')) return 'f';
          if (prompt.includes('Sign-in service setup did not complete')) return 'c';
          return '';
        },
        runAccountServiceHomeEntryFn: async () => ({
          kind: 'failure' as const,
          stage: 'enter' as const,
          homeCredentialCommitted: false,
          recovery: 'use_home_auth' as const,
        }),
        runHappyCliStepFn: async (argv) => { calls.push([...argv]); return 0; },
      });

      expect(calls).toEqual([['home', 'create']]);
      expect(process.exitCode).toBeUndefined();
    });
  });

  it('treats HAPPIER_NONINTERACTIVE as zero-mutation even when a TTY is present', async () => {
    await withTempDir('happier-setup-env-noninteractive-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_NONINTERACTIVE: '1' });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const select = vi.fn(async (args: string[]) => args);
      const child = vi.fn(async () => 0);
      const previousExitCode = process.exitCode;
      try {
        await handleSetupCommand(['--home-url', 'https://home.example.test'], {
          applyServerSelectionFromArgs: select,
          isInteractiveTerminalFn: () => true,
          runHappyCliStepFn: child,
        });
        expect(select).not.toHaveBeenCalled();
        expect(child).not.toHaveBeenCalled();
        expect(process.exitCode).toBe(1);
      } finally {
        process.exitCode = previousExitCode;
      }
    });
  });

  it('does not consume descriptor stdin when non-interactive setup must change nothing', async () => {
    const { handleSetupCommand } = await importHandleSetupCommand();
    const readHomeDescriptorTextFn = vi.fn(async () => {
      throw new Error('descriptor stdin must not be read');
    });

    await handleSetupCommand(['--home-descriptor-file', '-', '--non-interactive'], {
      readHomeDescriptorTextFn,
      isInteractiveTerminalFn: () => false,
    });

    expect(readHomeDescriptorTextFn).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('does not consume descriptor stdin before rejecting a run with no interactive terminal', async () => {
    const { handleSetupCommand } = await importHandleSetupCommand();
    const readDescriptor = vi.fn(async () => {
      throw new Error('descriptor stdin must not be read');
    });

    await handleSetupCommand(['--home-descriptor-file', '-'], {
      isInteractiveTerminalFn: () => false,
      readHomeDescriptorTextFn: readDescriptor,
    });

    expect(readDescriptor).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('writes nothing when --yes does not name a relay', async () => {
    await withTempDir('happier-setup-run-yes-needs-relay-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();

      const applyServerSelectionFromArgs = vi.fn(async (args: string[]) => args);
      const runHappyCliStepFn = vi.fn(async () => 0);
      const previousExitCode = process.exitCode;
      try {
        await handleSetupCommand(['--yes'], {
          applyServerSelectionFromArgs,
          readCredentialsFn: async () => null,
          readMachineRegistrationFn: async () => ({}),
          isInteractiveTerminalFn: () => false,
          promptInputFn: async () => {
            throw new Error('prompt should not be used');
          },
          runHappyCliStepFn,
        });

        expect(applyServerSelectionFromArgs).not.toHaveBeenCalled();
        expect(runHappyCliStepFn).not.toHaveBeenCalled();
        expect(stripAnsi(output.logs.join('\n'))).toContain('choose a Home');
        expect(process.exitCode).toBe(1);
      } finally {
        process.exitCode = previousExitCode;
      }
    });
  });

  it('registers this computer under --yes when the Home is already signed in', async () => {
    await withTempDir('happier-setup-auth-when-machine-missing-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();

      const calls: string[][] = [];
      await handleSetupCommand(
        ['--relay-url', 'https://relay.example.test', '--yes', '--skip-daemon'],
        {
          applyServerSelectionFromArgs: async () => ['--yes', '--skip-daemon'],
          readCredentialsFn: async () => ({ encryption: { type: 'legacy', secret: new Uint8Array([1]) }, token: 't' } as any),
          readMachineRegistrationFn: async () => ({}),
          isInteractiveTerminalFn: () => false,
          promptInputFn: async () => {
            throw new Error('prompt should not be used');
          },
          runHappyCliStepFn: async (argv) => {
            calls.push([...argv]);
            return 0;
          },
        },
      );

      expect(calls).toEqual([
        ['auth', 'login', '--wait-timeout', '300', '--no-daemon-start'],
        ['agents', 'setup', '--yes'],
      ]);
    });
  });

  it('does not force persistence when relay-url already matches the active server selection', async () => {
    await withTempDir('happier-setup-no-persist-when-already-selected-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://relay.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();

      const calls: string[][] = [];
      const applyServerSelectionFromArgs = async (args: string[]) => {
        expect(args).toEqual([
          '--server-url',
          'https://relay.example.test',
          '--yes',
          '--skip-daemon',
        ]);
        return ['--yes', '--skip-daemon'];
      };

      await handleSetupCommand(
        ['--relay-url', 'https://relay.example.test', '--yes', '--skip-daemon'],
        {
          applyServerSelectionFromArgs,
          readCredentialsFn: async () => ({ encryption: { type: 'legacy', secret: new Uint8Array([1]) }, token: 't' } as any),
          readMachineRegistrationFn: async () => ({ machineId: 'mid_123', confirmedByServer: true }),
          isInteractiveTerminalFn: () => false,
          promptInputFn: async () => {
            throw new Error('prompt should not be used');
          },
          runHappyCliStepFn: async (argv) => {
            calls.push([...argv]);
            return 0;
          },
        },
      );

      expect(calls).toEqual([['agents', 'setup', '--yes']]);
    });
  });

  it('does not reselect the relay or re-prompt auth when relay-url already matches the active server selection', async () => {
    await withTempDir('happier-setup-no-reselect-current-relay-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://relay.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();

      const calls: string[][] = [];
      await handleSetupCommand(
        ['--relay-url', 'https://relay.example.test', '--yes', '--skip-daemon'],
        {
          applyServerSelectionFromArgs: async () => {
            throw new Error('relay selection should not be re-applied when the relay URL already matches the active server');
          },
          readCredentialsFn: async () => ({ encryption: { type: 'legacy', secret: new Uint8Array([1]) }, token: 't' } as any),
          readMachineRegistrationFn: async () => ({ machineId: 'mid_123', confirmedByServer: true }),
          isInteractiveTerminalFn: () => false,
          promptInputFn: async () => {
            throw new Error('prompt should not be used');
          },
          runHappyCliStepFn: async (argv) => {
            calls.push([...argv]);
            return 0;
          },
        },
      );

      expect(calls).toEqual([['agents', 'setup', '--yes']]);
    });
  });

  it('guides default release-channel switching and background-service replacement before daemon setup', async () => {
    await withTempDir('happier-setup-guided-daemon-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://relay.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();

      const calls: string[][] = [];
      const writeDefaultManagedReleaseChannelFn: typeof import('@happier-dev/cli-common/firstPartyRuntime').writeDefaultManagedReleaseChannel = vi.fn(async () => ({
        releaseChannel: 'preview' as const,
        statePath: `${homeDir}/default-cli-release-channel.json`,
      }));
      const syncInstalledFirstPartyShimsFn = vi.fn(async (): Promise<SyncInstalledFirstPartyShimsResult> => ({
        shimPaths: [`${homeDir}/bin/happier`],
      }));
      const promptInputFn = vi.fn<(prompt: string) => Promise<string>>()
        .mockResolvedValueOnce('y')
        .mockResolvedValueOnce('y')
        .mockResolvedValueOnce('y');

      await handleSetupCommand(
        ['--relay-url', 'https://relay.example.test', '--yes'],
        {
          quiet: true,
          invocation: 'authenticated-home-create-continuation',
          applyServerSelectionFromArgs: async () => ['--yes'],
          readCredentialsFn: async () => ({ encryption: { type: 'legacy', secret: new Uint8Array([1]) }, token: 't' } as any),
          readMachineRegistrationFn: async () => ({ machineId: 'mid_123', confirmedByServer: true }),
          isInteractiveTerminalFn: () => true,
          promptInputFn,
          isUserServiceManagerAvailableFn: () => true,
          readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance({
            targetReleaseChannel: 'preview',
            currentDefaultReleaseChannel: 'stable',
            managedReleaseChannels: [
              {
                releaseChannel: 'stable',
                label: 'stable',
                version: '1.0.0',
                installationId: 'stable-install',
                installationPath: '/managed/stable',
                invokerName: 'happier',
                isDefault: true,
                onPath: true,
              },
              {
                releaseChannel: 'preview',
                label: 'preview',
                version: '2.0.0',
                installationId: 'preview-install',
                installationPath: '/managed/preview',
                invokerName: 'hprev',
                isDefault: false,
                onPath: true,
              },
            ],
            manualRelayOwner: {
              currentReleaseChannel: 'stable',
              currentCliVersion: '0.2.0',
            },
            exactDefaultServiceExists: false,
            conflictingServices: [
              {
                label: 'com.happier.cli.daemon.stable.default',
                releaseChannel: 'stable',
                targetMode: 'pinned',
                running: true,
                serverUrl: 'https://relay.example.test',
                happierHomeDir: homeDir,
              },
            ],
            shouldOfferDefaultReleaseChannelSwitch: true,
            shouldPromptForManualRelayTakeover: true,
            shouldPromptForServiceReplacement: true,
          }),
          writeDefaultManagedReleaseChannelFn,
          syncInstalledFirstPartyShimsFn,
          runHappyCliStepFn: async (argv) => {
            calls.push([...argv]);
            return 0;
          },
        },
      );

      expect(promptInputFn).toHaveBeenNthCalledWith(
        1,
        'Make preview the default release-channel before installing the default background service targeting https://relay.example.test? [Y/n] ',
      );
      expect(promptInputFn).toHaveBeenNthCalledWith(
        2,
        'This computer is currently using a temporary relay process for https://relay.example.test. Continue to stop that process and switch this computer to the background service? [Y/n] ',
      );
      expect(promptInputFn).toHaveBeenNthCalledWith(
        3,
        'This computer already has conflicting Happier background services. Replace them before installing the default background service targeting https://relay.example.test? [Y/n] ',
      );
      expect(writeDefaultManagedReleaseChannelFn).toHaveBeenCalledWith({
        processEnv: process.env,
        releaseChannel: 'preview',
      });
      expect(syncInstalledFirstPartyShimsFn).toHaveBeenCalledWith({
        componentId: 'happier-cli',
        channel: 'preview',
        processEnv: process.env,
      });
      expect(calls).toEqual([
        ['service', 'install', '--takeover', '--replace-existing=all', '--yes'],
        ['service', 'start', '--takeover'],
        ['agents', 'setup', '--yes'],
      ]);
    });
  });

  it('starts the existing default background service with takeover instead of reinstalling it', async () => {
    await withTempDir('happier-setup-takeover-existing-default-background-service-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://relay.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();

      const calls: string[][] = [];
      const promptInputFn = vi.fn<(prompt: string) => Promise<string>>()
        .mockResolvedValueOnce('y');

      await handleSetupCommand(
        ['--relay-url', 'https://relay.example.test', '--yes'],
        {
          quiet: true,
          invocation: 'authenticated-home-create-continuation',
          applyServerSelectionFromArgs: async () => ['--yes'],
          readCredentialsFn: async () => ({ encryption: { type: 'legacy', secret: new Uint8Array([1]) }, token: 't' } as any),
          readMachineRegistrationFn: async () => ({ machineId: 'mid_123', confirmedByServer: true }),
          isInteractiveTerminalFn: () => true,
          promptInputFn,
          isUserServiceManagerAvailableFn: () => true,
          readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance({
            exactDefaultServiceExists: true,
            manualRelayOwner: {
              currentReleaseChannel: 'stable',
              currentCliVersion: '0.2.0',
            },
            shouldPromptForManualRelayTakeover: true,
            managedReleaseChannels: [
              {
                releaseChannel: 'stable',
                label: 'stable',
                version: '1.0.0',
                installationId: 'stable-install',
                installationPath: '/managed/stable',
                invokerName: 'happier',
                isDefault: true,
                onPath: true,
              },
            ],
          }),
          runHappyCliStepFn: async (argv) => {
            calls.push([...argv]);
            return 0;
          },
        },
      );

      expect(promptInputFn).toHaveBeenCalledWith(
        'This computer is currently using a temporary relay process for https://relay.example.test. Continue to stop that process and switch this computer to the background service? [Y/n] ',
      );
      expect(calls).toEqual([
        ['service', 'start', '--takeover'],
        ['agents', 'setup', '--yes'],
      ]);
    });
  });

  it('moves a running background service to the Home that was just created without reinstalling it', async () => {
    await withTempDir('happier-setup-reuse-default-background-service-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://relay.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();

      const calls: string[][] = [];
      await handleSetupCommand(
        ['--relay-url', 'https://relay.example.test', '--yes'],
        {
          quiet: true,
          invocation: 'authenticated-home-create-continuation',
          applyServerSelectionFromArgs: async () => ['--yes'],
          readCredentialsFn: async () => ({ encryption: { type: 'legacy', secret: new Uint8Array([1]) }, token: 't' } as any),
          readMachineRegistrationFn: async () => ({ machineId: 'mid_123', confirmedByServer: true }),
          isInteractiveTerminalFn: () => false,
          promptInputFn: async () => {
            throw new Error('prompt should not be used');
          },
          isUserServiceManagerAvailableFn: () => true,
          readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance({
            exactDefaultServiceExists: true,
            exactDefaultServiceRunning: true,
            managedReleaseChannels: [
              {
                releaseChannel: 'stable',
                label: 'stable',
                version: '1.0.0',
                installationId: 'stable-install',
                installationPath: '/managed/stable',
                invokerName: 'happier',
                isDefault: true,
                onPath: true,
              },
            ],
          }),
          runHappyCliStepFn: async (argv) => {
            calls.push([...argv]);
            return 0;
          },
        },
      );

      expect(calls).toEqual([
        ['service', 'restart'],
        ['agents', 'setup', '--yes'],
      ]);
    });
  });

  it('starts an exact installed default background service that is stopped', async () => {
    await withTempDir('happier-setup-start-stopped-default-background-service-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://relay.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();

      const calls: string[][] = [];
      await handleSetupCommand(
        ['--relay-url', 'https://relay.example.test', '--yes'],
        {
          quiet: true,
          invocation: 'authenticated-home-create-continuation',
          applyServerSelectionFromArgs: async () => ['--yes'],
          readCredentialsFn: async () => ({ encryption: { type: 'legacy', secret: new Uint8Array([1]) }, token: 't' } as any),
          readMachineRegistrationFn: async () => ({ machineId: 'mid_123', confirmedByServer: true }),
          isInteractiveTerminalFn: () => false,
          promptInputFn: async () => {
            throw new Error('prompt should not be used');
          },
          isUserServiceManagerAvailableFn: () => true,
          readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance({
            exactDefaultServiceExists: true,
            exactDefaultServiceRunning: false,
          }),
          runHappyCliStepFn: async (argv) => {
            calls.push([...argv]);
            return 0;
          },
        },
      );

      expect(calls).toEqual([
        ['service', 'start'],
        ['agents', 'setup', '--yes'],
      ]);
    });
  });

  it('restarts the reused default background service when setup switched this computer to another relay', async () => {
    await withTempDir('happier-setup-reuse-default-background-service-new-relay-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://old-relay.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();

      const calls: string[][] = [];
      await handleSetupCommand(
        ['--relay-url', 'https://new-relay.example.test', '--yes'],
        {
          quiet: true,
          invocation: 'authenticated-home-create-continuation',
          applyServerSelectionFromArgs: async () => ['--yes'],
          readCredentialsFn: async () => ({ encryption: { type: 'legacy', secret: new Uint8Array([1]) }, token: 't' } as any),
          readMachineRegistrationFn: async () => ({ machineId: 'mid_123', confirmedByServer: true }),
          isInteractiveTerminalFn: () => false,
          promptInputFn: async () => {
            throw new Error('prompt should not be used');
          },
          isUserServiceManagerAvailableFn: () => true,
          readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance({
            targetServerUrl: 'https://new-relay.example.test',
            exactDefaultServiceExists: true,
            managedReleaseChannels: [
              {
                releaseChannel: 'stable',
                label: 'stable',
                version: '1.0.0',
                installationId: 'stable-install',
                installationPath: '/managed/stable',
                invokerName: 'happier',
                isDefault: true,
                onPath: true,
              },
            ],
          }),
          runHappyCliStepFn: async (argv) => {
            calls.push([...argv]);
            return 0;
          },
        },
      );

      // The service resolved its relay when it started, which was before this
      // run switched the machine. Reusing it as-is leaves it on the old relay.
      expect(calls).toEqual([
        ['service', 'restart'],
        ['agents', 'setup', '--yes'],
      ]);
    });
  });

  it('keeps the reason of a step that failed after the Home was made', async () => {
    await withTempDir('happier-setup-quiet-step-reason-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://new-relay.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      // Only the child process is a stand-in: it fails the way a real step does, with its reason on stderr.
      const spawnCli = await import('@/utils/spawnHappyCLI');
      const spawned = vi.spyOn(spawnCli, 'spawnHappyCLI').mockImplementation((_args, options) => spawn(
        process.execPath, ['-e', "console.error('The Home did not answer.'); process.exitCode = 1"], options ?? {},
      ));
      try {
        await expect(handleSetupCommand(['--relay-url', 'https://new-relay.example.test', '--yes'], {
          quiet: true,
          invocation: 'authenticated-home-create-continuation',
          applyServerSelectionFromArgs: async () => ['--yes'],
          readCredentialsFn: async () => ({ encryption: { type: 'legacy', secret: new Uint8Array([1]) }, token: 't' } as any),
          readMachineRegistrationFn: async () => ({ machineId: 'mid_123', confirmedByServer: true }),
          isInteractiveTerminalFn: () => false,
          isUserServiceManagerAvailableFn: () => true,
          readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance({
            targetServerUrl: 'https://new-relay.example.test', exactDefaultServiceExists: true, exactDefaultServiceRunning: false,
          }),
        })).rejects.toThrow(/Setup step failed \(exit 1\): .*service start\nThe Home did not answer\./);
      } finally {
        spawned.mockRestore();
      }
    });
  });

  it('does not switch the default release-channel when setup is later cancelled by keeping conflicting services', async () => {
    await withTempDir('happier-setup-guided-decline-after-switch-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://relay.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();

      const calls: string[][] = [];
      const writeDefaultManagedReleaseChannelFn: typeof import('@happier-dev/cli-common/firstPartyRuntime').writeDefaultManagedReleaseChannel = vi.fn(async () => ({
        releaseChannel: 'preview' as const,
        statePath: `${homeDir}/default-cli-release-channel.json`,
      }));
      const syncInstalledFirstPartyShimsFn = vi.fn(async (): Promise<SyncInstalledFirstPartyShimsResult> => ({
        shimPaths: [`${homeDir}/bin/happier`],
      }));
      const promptInputFn = vi.fn<(prompt: string) => Promise<string>>()
        .mockResolvedValueOnce('y')
        .mockResolvedValueOnce('n');

      await expect(handleSetupCommand(
        ['--relay-url', 'https://relay.example.test', '--yes'],
        {
          quiet: true,
          invocation: 'authenticated-home-create-continuation',
          applyServerSelectionFromArgs: async (args) => args,
          readCredentialsFn: async () => ({ encryption: { type: 'legacy', secret: new Uint8Array([1]) }, token: 't' } as any),
          readMachineRegistrationFn: async () => ({ machineId: 'mid_123', confirmedByServer: true }),
          isInteractiveTerminalFn: () => true,
          promptInputFn,
          isUserServiceManagerAvailableFn: () => true,
          readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance({
            targetReleaseChannel: 'preview',
            currentDefaultReleaseChannel: 'stable',
            managedReleaseChannels: [
              {
                releaseChannel: 'stable',
                label: 'stable',
                version: '1.0.0',
                installationId: 'stable-install',
                installationPath: '/managed/stable',
                invokerName: 'happier',
                isDefault: true,
                onPath: true,
              },
              {
                releaseChannel: 'preview',
                label: 'preview',
                version: '2.0.0',
                installationId: 'preview-install',
                installationPath: '/managed/preview',
                invokerName: 'hprev',
                isDefault: false,
                onPath: true,
              },
            ],
            exactDefaultServiceExists: false,
            conflictingServices: [
              {
                label: 'com.happier.cli.daemon.stable.default',
                releaseChannel: 'stable',
                targetMode: 'pinned',
                running: true,
                serverUrl: 'https://relay.example.test',
                happierHomeDir: homeDir,
              },
            ],
            shouldOfferDefaultReleaseChannelSwitch: true,
            shouldPromptForServiceReplacement: true,
          }),
          writeDefaultManagedReleaseChannelFn,
          syncInstalledFirstPartyShimsFn,
          runHappyCliStepFn: async (argv) => {
            calls.push([...argv]);
            return 0;
          },
        },
      )).rejects.toMatchObject({ code: 'home_create_reconciliation_failed' });

      expect(promptInputFn).toHaveBeenNthCalledWith(
        1,
        'Make preview the default release-channel before installing the default background service targeting https://relay.example.test? [Y/n] ',
      );
      expect(promptInputFn).toHaveBeenNthCalledWith(
        2,
        'This computer already has conflicting Happier background services. Replace them before installing the default background service targeting https://relay.example.test? [Y/n] ',
      );
      expect(writeDefaultManagedReleaseChannelFn).not.toHaveBeenCalled();
      expect(syncInstalledFirstPartyShimsFn).not.toHaveBeenCalled();
      expect(calls).toEqual([]);
    });
  });

  it('reports guided background-service cancellation as incomplete without running service or provider steps', async () => {
    await withTempDir('happier-setup-guidance-cancel-incomplete-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://relay.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const calls: string[][] = [];
      const promptInputFn = vi.fn<(prompt: string) => Promise<string>>()
        .mockResolvedValueOnce('n');

      await handleSetupCommand(['--relay-url', 'https://relay.example.test'], {
        readCredentialsFn: async () => ({ encryption: null, token: 't' }),
        readMachineRegistrationFn: async () => ({ machineId: 'mid_123', confirmedByServer: true }),
        isInteractiveTerminalFn: () => true,
        promptInputFn,
        isUserServiceManagerAvailableFn: () => true,
        readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance({
          exactDefaultServiceExists: false,
          conflictingServices: [{
            label: 'com.happier.cli.daemon.stable.default',
            releaseChannel: 'stable',
            targetMode: 'pinned',
            running: true,
            serverUrl: 'https://other.example.test',
            happierHomeDir: homeDir,
          }],
          shouldPromptForServiceReplacement: true,
        }),
        runHappyCliStepFn: async (argv) => {
          calls.push([...argv]);
          return 0;
        },
      });

      expect(calls).toEqual([]);
      expect(process.exitCode).toBe(1);
      const text = stripAnsi(output.logs.join('\n'));
      expect(text).toContain('Existing background services were left unchanged.');
      expect(text).toContain('--skip-daemon');
      expect(text).not.toContain('Setup complete.');
    });
  });

  it('continues on the valid current channel when the optional default-channel switch is declined', async () => {
    await withTempDir('happier-setup-channel-offer-declined-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://relay.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const calls: string[][] = [];
      const writeDefaultManagedReleaseChannelFn = vi.fn(async () => ({
        releaseChannel: 'preview' as const,
        statePath: `${homeDir}/default-cli-release-channel.json`,
      }));

      await handleSetupCommand(['--relay-url', 'https://relay.example.test', '--yes', '--skip-providers'], {
        quiet: true,
        invocation: 'authenticated-home-create-continuation',
        applyServerSelectionFromArgs: async (args) => args,
        readCredentialsFn: async () => ({ encryption: { type: 'legacy', secret: new Uint8Array([1]) }, token: 't' } as any),
        readMachineRegistrationFn: async () => ({ machineId: 'mid_123', confirmedByServer: true }),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async () => 'n',
        isUserServiceManagerAvailableFn: () => true,
        readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance({
          targetReleaseChannel: 'preview',
          currentDefaultReleaseChannel: 'stable',
          shouldOfferDefaultReleaseChannelSwitch: true,
        }),
        writeDefaultManagedReleaseChannelFn,
        runHappyCliStepFn: async (argv) => { calls.push([...argv]); return 0; },
      });

      expect(writeDefaultManagedReleaseChannelFn).not.toHaveBeenCalled();
      expect(calls).toEqual([
        ['service', 'install'],
        ['service', 'start'],
      ]);
      expect(process.exitCode).toBeUndefined();
    });
  });

  it('does not let a non-interactive Home-create continuation take over services or switch channels', async () => {
    await withTempDir('happier-setup-guided-noninteractive-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://relay.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();

      const writeDefaultManagedReleaseChannelFn: typeof import('@happier-dev/cli-common/firstPartyRuntime').writeDefaultManagedReleaseChannel = vi.fn(async () => ({
        releaseChannel: 'preview' as const,
        statePath: `${homeDir}/default-cli-release-channel.json`,
      }));
      const syncInstalledFirstPartyShimsFn = vi.fn(async (): Promise<SyncInstalledFirstPartyShimsResult> => ({
        shimPaths: [`${homeDir}/bin/happier`],
      }));
      const calls: string[][] = [];

      await expect(handleSetupCommand(
        ['--relay-url', 'https://relay.example.test', '--yes'],
        {
          quiet: true,
          invocation: 'authenticated-home-create-continuation',
          applyServerSelectionFromArgs: async (args) => args,
          readCredentialsFn: async () => ({ encryption: { type: 'legacy', secret: new Uint8Array([1]) }, token: 't' } as any),
          readMachineRegistrationFn: async () => ({ machineId: 'mid_123', confirmedByServer: true }),
          isInteractiveTerminalFn: () => false,
          promptInputFn: async () => {
            throw new Error('prompt should not be used');
          },
          isUserServiceManagerAvailableFn: () => true,
          readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance({
            targetReleaseChannel: 'preview',
            currentDefaultReleaseChannel: 'stable',
            managedReleaseChannels: [
              {
                releaseChannel: 'preview',
                label: 'preview',
                version: '2.0.0',
                installationId: 'preview-install',
                installationPath: '/managed/preview',
                invokerName: 'hprev',
                isDefault: false,
                onPath: true,
              },
            ],
            shouldOfferDefaultReleaseChannelSwitch: true,
            conflictingServices: [{
              label: 'com.happier.cli.daemon.stable.default',
              releaseChannel: 'stable',
              targetMode: 'pinned',
              running: true,
              serverUrl: 'https://other.example.test',
              happierHomeDir: homeDir,
            }],
            shouldPromptForServiceReplacement: true,
          }),
          writeDefaultManagedReleaseChannelFn,
          syncInstalledFirstPartyShimsFn,
          runHappyCliStepFn: async (argv) => {
            calls.push([...argv]);
            return 0;
          },
        },
      )).rejects.toMatchObject({ code: 'home_create_reconciliation_failed' });

      expect(writeDefaultManagedReleaseChannelFn).not.toHaveBeenCalled();
      expect(syncInstalledFirstPartyShimsFn).not.toHaveBeenCalled();
      expect(calls).toEqual([]);
    });
  });

  it('honors explicit non-interactive Home-create reconciliation decisions', async () => {
    await withTempDir('happier-setup-guided-noninteractive-explicit-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://relay.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const writeDefaultManagedReleaseChannelFn = vi.fn(async () => ({
        releaseChannel: 'preview' as const,
        statePath: `${homeDir}/default-cli-release-channel.json`,
      }));
      const syncInstalledFirstPartyShimsFn = vi.fn(async (): Promise<SyncInstalledFirstPartyShimsResult> => ({
        shimPaths: [`${homeDir}/bin/happier`],
      }));
      const calls: string[][] = [];

      await handleSetupCommand(
        ['--relay-url', 'https://relay.example.test', '--yes', '--switch-channel', '--replace-services'],
        {
          quiet: true,
          invocation: 'authenticated-home-create-continuation',
          applyServerSelectionFromArgs: async (args) => args,
          readCredentialsFn: async () => ({ encryption: { type: 'legacy', secret: new Uint8Array([1]) }, token: 't' } as any),
          readMachineRegistrationFn: async () => ({ machineId: 'mid_123', confirmedByServer: true }),
          isInteractiveTerminalFn: () => false,
          promptInputFn: async () => { throw new Error('prompt should not be used'); },
          isUserServiceManagerAvailableFn: () => true,
          readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance({
            targetReleaseChannel: 'preview',
            currentDefaultReleaseChannel: 'stable',
            managedReleaseChannels: [{
              releaseChannel: 'preview', label: 'preview', version: '2.0.0',
              installationId: 'preview-install', installationPath: '/managed/preview',
              invokerName: 'hprev', isDefault: false, onPath: true,
            }],
            shouldOfferDefaultReleaseChannelSwitch: true,
            conflictingServices: [{
              label: 'com.happier.cli.daemon.stable.default', releaseChannel: 'stable',
              targetMode: 'pinned', running: true, serverUrl: 'https://other.example.test',
              happierHomeDir: homeDir,
            }],
            shouldPromptForServiceReplacement: true,
          }),
          writeDefaultManagedReleaseChannelFn,
          syncInstalledFirstPartyShimsFn,
          runHappyCliStepFn: async (argv) => { calls.push([...argv]); return 0; },
        },
      );

      expect(writeDefaultManagedReleaseChannelFn).toHaveBeenCalledWith(expect.objectContaining({ releaseChannel: 'preview' }));
      expect(calls).toContainEqual(['service', 'install', '--replace-existing=all', '--yes']);
      expect(calls).not.toContainEqual(['service', 'uninstall', '--all', '--yes']);
    });
  });

  it.each([false, true])('prints a runnable command when no coding agent resolves (off PATH: %s)', async (offPath) => {
    const windows = process.platform === 'win32';
    const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
    const cmdPath = process.env.ComSpec ?? join(systemRoot, 'System32', 'cmd.exe');
    await withTempDir('happier-setup-no-agent-', async (homeDir) => {
      const installHome = offPath ? join(homeDir, 'Happier files') : homeDir;
      envScope.patch({
        HAPPIER_HOME_DIR: installHome,
        HAPPIER_SERVER_URL: 'https://relay.example.test',
        HAPPIER_ACTIVE_SERVER_ID: undefined,
        // Agent CLI resolution reads PATH, HOME and HAPPIER_HOME_DIR; pointing all
        // three at an empty temp tree is what makes "nothing installed" real here.
        HAPPIER_CLI_INVOKER_NAME: 'happier',
        PATH: '',
        HOME: homeDir,
      });
      if (offPath) {
        const { shimPaths } = resolveInstalledFirstPartyComponentPaths({
          componentId: 'happier-cli', channel: 'stable', processEnv: process.env,
        });
        const shim = shimPaths.find(path => basename(path) === (windows ? 'happier.exe' : 'happier'));
        if (!shim) throw new Error('Expected the stable Happier shim');
        await mkdir(dirname(shim), { recursive: true });
        if (windows) {
          await copyFile(process.execPath, shim);
          // The printed setup command starts the stand-in with a script named "agents".
          await writeFile(join(homeDir, 'agents'), 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
        } else {
          await writeFile(shim, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o700 });
        }
      }
      const restoreOverrides = withoutAgentCliPathOverrides();
      const { handleSetupCommand } = await importHandleSetupCommand();

      try {
        await handleSetupCommand(
          ['--relay-url', 'https://relay.example.test', '--skip-daemon', '--skip-providers'],
          {
            applyServerSelectionFromArgs: async (args) => args,
            readCredentialsFn: async () => ({ encryption: { type: 'legacy', secret: new Uint8Array([1]) }, token: 't' } as any),
            readMachineRegistrationFn: async () => ({ machineId: 'mid_123', confirmedByServer: true }),
            isInteractiveTerminalFn: () => true,
            promptInputFn: async () => '',
            runHappyCliStepFn: async () => 0,
          },
        );
      } finally {
        restoreOverrides();
      }

      const text = stripAnsi(output.logs.join('\n'));
      expect(text).toContain('No coding agent found on this computer.');
      for (const agentId of getAgentCliSetupRecommendedIds()) {
        if (offPath && windows) {
          const install = text.split('\n').map(line => line.trim())
            .find(line => line.startsWith('PowerShell: ') && line.includes(` 'install' '${agentId}'`));
          const match = install?.match(/^PowerShell: (.*) or cmd\.exe: (.*)$/u);
          if (!match) throw new Error('Expected both Windows shell commands');
          const powerShell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
          const fromPowerShell = execFileSync(powerShell, ['-NoProfile', '-NonInteractive', '-Command', match[1]!], {
            cwd: homeDir, encoding: 'utf8',
          });
          const fromCmd = spawnSync(cmdPath, ['/D', '/S', '/C', `"${match[2]}"`], {
            cwd: homeDir, encoding: 'utf8', windowsVerbatimArguments: true,
          }).stdout;
          expect(JSON.parse(fromPowerShell)).toEqual(['install', agentId]);
          expect(JSON.parse(fromCmd)).toEqual(['install', agentId]);
        } else if (offPath) {
          const install = text.split('\n').map(line => line.trim()).find(line => line.endsWith(` 'install' '${agentId}'`) || line.endsWith(` install ${agentId}`));
          expect(install).toBeDefined();
          expect(execFileSync('/bin/sh', ['-c', install!], { encoding: 'utf8' }).trim().split('\n'))
            .toEqual(['agents', 'install', agentId]);
        } else {
          expect(text).toContain(`happier agents install ${agentId}`);
        }
      }
      expect(text).toContain('Setup complete.');
    });
  }, 180_000);

  it.each([
    ['failed', 1, true],
    ['was declined', AUTHENTICATION_DECLINED_EXIT_CODE, false],
  ])('asks to run setup again when signing in %s only if that helps', async (_outcome, exitCode, asksAgain) => {
    await withTempDir('happier-setup-declined-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://relay.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      const steps: string[] = [];
      try {
        const { handleSetupCommand } = await importHandleSetupCommand();
        await handleSetupCommand(['--relay-url', 'https://relay.example.test', '--skip-daemon', '--skip-providers'], {
          applyServerSelectionFromArgs: async (args) => args,
          readCredentialsFn: async () => null,
          readMachineRegistrationFn: async () => ({}),
          isInteractiveTerminalFn: () => true,
          promptInputFn: async () => '',
          runHappyCliStepFn: async (argv) => { steps.push(argv.slice(0, 2).join(' ')); return exitCode; },
          listInstalledAgentIdsFn: async () => ['codex'],
        });
        expect(steps).toEqual(['auth login']);
        expect(process.exitCode).toBe(exitCode);
        expect(errors.mock.calls.flat().join('\n').includes('Setup is not finished')).toBe(asksAgain);
      } finally {
        errors.mockRestore();
      }
    });
  });

  it.skipIf(process.platform === 'win32')('ends with commands that work in this terminal while its PATH misses Happier', async () => {
    await withTempDir('happier-setup-off-path-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: 'https://relay.example.test',
        HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_CLI_INVOKER_NAME: 'happier',
        PATH: '',
        HOME: homeDir,
      });
      reloadConfiguration();
      const [shim] = resolveInstalledFirstPartyComponentPaths({
        componentId: 'happier-cli', channel: configuration.publicReleaseRing, processEnv: process.env,
      }).shimPaths;
      await mkdir(dirname(shim!), { recursive: true });
      await writeFile(shim!, '#!/bin/sh\n', { mode: 0o755 });
      const run = async (): Promise<string> => {
        const { handleSetupCommand } = await importHandleSetupCommand();
        output.logs.length = 0;
        await handleSetupCommand(['--relay-url', 'https://relay.example.test', '--skip-daemon', '--skip-providers'], {
          applyServerSelectionFromArgs: async (args) => args,
          readCredentialsFn: async () => ({ encryption: { type: 'legacy', secret: new Uint8Array([1]) }, token: 't' } as any),
          readMachineRegistrationFn: async () => ({ machineId: 'mid_123', confirmedByServer: true }),
          isInteractiveTerminalFn: () => true,
          promptInputFn: async () => '',
          runHappyCliStepFn: async () => 0,
          listInstalledAgentIdsFn: async () => ['codex'],
        });
        return stripAnsi(output.logs.join('\n'));
      };
      expect(await run()).toContain(`CLI: ${shim} codex`);
      envScope.patch({ PATH: dirname(shim!) });
      expect(await run()).toContain('CLI: happier codex');
    });
  });

  it('does not warn about a missing coding agent when one resolves', async () => {
    await withTempDir('happier-setup-agent-present-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://relay.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();

      await handleSetupCommand(
        ['--relay-url', 'https://relay.example.test', '--skip-daemon', '--skip-providers'],
        {
          applyServerSelectionFromArgs: async (args) => args,
          readCredentialsFn: async () => ({ encryption: { type: 'legacy', secret: new Uint8Array([1]) }, token: 't' } as any),
          readMachineRegistrationFn: async () => ({ machineId: 'mid_123', confirmedByServer: true }),
          isInteractiveTerminalFn: () => true,
          promptInputFn: async () => '',
          runHappyCliStepFn: async () => 0,
          listInstalledAgentIdsFn: async () => ['alpha'],
        },
      );

      const text = stripAnsi(output.logs.join('\n'));
      expect(text).not.toContain('No coding agent found');
      expect(text).toContain('Setup complete.');
    });
  });

  it('does not run the optional agent chooser when an agent is already installed', async () => {
    await withTempDir('happier-setup-agent-present-no-upsell-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://relay.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();
      const childSteps: string[][] = [];

      await handleSetupCommand(['--relay-url', 'https://relay.example.test', '--skip-daemon'], {
        applyServerSelectionFromArgs: async (args) => args,
        readCredentialsFn: async () => ({ encryption: { type: 'legacy', secret: new Uint8Array([1]) }, token: 't' } as any),
        readMachineRegistrationFn: async () => ({ machineId: 'mid_123', confirmedByServer: true }),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async () => '',
        runHappyCliStepFn: async (argv) => { childSteps.push([...argv]); return 0; },
        listInstalledAgentIdsFn: async () => ['codex'],
      });

      expect(childSteps.some((argv) => argv[0] === 'agents')).toBe(false);
    });
  });

  it('re-detects after the agent setup step and warns when no executable actually resolves', async () => {
    await withTempDir('happier-setup-agent-installed-by-setup-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://relay.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();

      await handleSetupCommand(
        ['--relay-url', 'https://relay.example.test', '--skip-daemon'],
        {
          applyServerSelectionFromArgs: async (args) => args,
          readCredentialsFn: async () => ({ encryption: { type: 'legacy', secret: new Uint8Array([1]) }, token: 't' } as any),
          readMachineRegistrationFn: async () => ({ machineId: 'mid_123', confirmedByServer: true }),
          isInteractiveTerminalFn: () => true,
          promptInputFn: async () => '',
          runHappyCliStepFn: async () => 0,
          listInstalledAgentIdsFn: async () => [],
        },
      );

      const text = stripAnsi(output.logs.join('\n'));
      expect(text).toContain('No coding agent found');
      expect(text).toContain('connected, but you still need a coding agent');
    });
  });

  it('delegates the five-minute bound to the auth command that owns polling', async () => {
    await withTempDir('happier-setup-auth-timeout-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://relay.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { handleSetupCommand } = await importHandleSetupCommand();

      const previousExitCode = process.exitCode;
      const calls: string[][] = [];
      try {
        await handleSetupCommand(
          ['--relay-url', 'https://relay.example.test', '--skip-daemon', '--skip-providers'],
          {
            applyServerSelectionFromArgs: async (args) => args,
            readCredentialsFn: async () => null,
            isInteractiveTerminalFn: () => true,
            promptInputFn: async () => '',
            isUserServiceManagerAvailableFn: () => true,
            readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance(),
            runHappyCliStepFn: async (argv) => {
              calls.push([...argv]);
              return argv[0] === 'auth' ? 1 : 0;
            },
          },
        );

        expect(calls).toEqual([['auth', 'login', '--wait-timeout', '300', '--no-daemon-start']]);
        expect(process.exitCode).toBe(1);
      } finally {
        process.exitCode = previousExitCode;
      }
    });
  });

  /**
   * Credentials are stored per relay profile, so the relay has to be settled
   * before `happier auth login` runs: a self-hoster who signs in first and points
   * at their own relay afterwards ends up with two accounts, not a moved one.
   */
  describe('where the relay lives', () => {
    it('runs the Account Service Home-entry coordinator for fresh default Cloud setup instead of generic Home auth', async () => {
      await withTempDir('happier-setup-account-service-default-', async (homeDir) => {
        envScope.patch({ HAPPIER_BUILD_DEFAULT_PROFILE_JSON: DISTRIBUTED_CLOUD_PROFILE, HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
        const { handleSetupCommand } = await importHandleSetupCommand();

        const runAccountServiceHomeEntryFn = vi.fn(async (input: CliAccountServiceSetupEntryInput) =>
          await completeAccountServiceHomeEntry(input, {
            homeServerIdentityId: 'srv_home_studio',
            profileId: 'studio',
            selection: 'preferred',
          }));
        const childCalls: string[][] = [];

        await handleSetupCommand(['--skip-daemon', '--skip-providers'], {
          applyServerSelectionFromArgs: async (selectionArgs) => selectionArgs.filter(
            (argument) => argument !== '--server' && argument !== 'cloud',
          ),
          readCredentialsFn: async () => null,
          readMachineRegistrationFn: async () => ({}),
          isInteractiveTerminalFn: () => true,
          promptInputFn: async (prompt) => prompt.includes('How would you like to set up this computer?') ? 'f' : '',
          runAccountServiceHomeEntryFn,
          runHappyCliStepFn: async (argv) => {
            childCalls.push([...argv]);
            return 0;
          },
        });

        expect(runAccountServiceHomeEntryFn).toHaveBeenCalledTimes(1);
        expect(runAccountServiceHomeEntryFn.mock.calls[0]?.[0]).toMatchObject({
          context: { kind: 'none' },
          intent: { kind: 'enter', target: { kind: 'automatic' } },
        });
        expect(runAccountServiceHomeEntryFn.mock.calls[0]?.[0]).not.toHaveProperty('timeoutMs');
        expect(childCalls).not.toContainEqual(expect.arrayContaining(['auth', 'login']));
      });
    });

    it('continues material-needed Account Service entry through exact-Home auth before focusing', async () => {
      await withTempDir('happier-setup-account-service-material-recovery-', async (homeDir) => {
        envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
        const { handleSetupCommand } = await importHandleSetupCommand();
        const accountServiceEntry = vi.fn(async () => ({
          kind: 'home_material_required' as const,
          homeServerIdentityId: 'srv_home_studio',
          profileId: 'studio',
          reason: 'missing_material' as const,
        }));
        const preparedTargets: string[][] = [];
        const childCalls: string[][] = [];
        const focusedProfiles: string[] = [];
        let credentialReads = 0;

        await handleSetupCommand(['--skip-daemon', '--skip-providers'], {
          readCredentialsFn: async () => {
            credentialReads += 1;
            return credentialReads === 1 ? null : { token: 'home-token', encryption: null };
          },
          readMachineRegistrationFn: async () => ({}),
          isInteractiveTerminalFn: () => true,
          promptInputFn: async (prompt) => prompt.includes('How would you like to set up this computer?') ? 'f' : '',
          runAccountServiceHomeEntryFn: accountServiceEntry,
          prepareServerSelectionFromArgsFn: async (args) => {
            preparedTargets.push([...args]);
            return { profileId: 'studio', rest: args.filter((argument) => argument !== '--server' && argument !== 'studio' && argument !== '--persist') };
          },
          useHomeProfileFn: async (profileId) => {
            focusedProfiles.push(profileId);
            return { id: profileId } as never;
          },
          runHappyCliStepFn: async (argv) => {
            childCalls.push([...argv]);
            return 0;
          },
        });

        expect(accountServiceEntry).toHaveBeenCalledOnce();
        expect(preparedTargets).toContainEqual(expect.arrayContaining(['--server', 'studio']));
        expect(childCalls).toEqual([[
          'auth',
          'login',
          '--wait-timeout',
          '300',
          '--recover-account-material',
          '--no-daemon-start',
        ]]);
        expect(focusedProfiles).toEqual(['studio']);
      });
    });

    it('retries a committed Home material check without repeating Account Service entry or Home auth', async () => {
      await withTempDir('happier-setup-account-service-material-retry-', async (homeDir) => {
        envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
        const { handleSetupCommand } = await importHandleSetupCommand();
        let accountServiceInput: CliAccountServiceSetupEntryInput | null = null;
        const retry = vi.fn(async () => await completeAccountServiceHomeEntry(accountServiceInput!, {
          homeServerIdentityId: 'srv_home_studio',
          profileId: 'studio',
          selection: 'preferred',
        }));
        const accountServiceEntry = vi.fn(async (input: CliAccountServiceSetupEntryInput) => {
          accountServiceInput = input;
          return {
            kind: 'failure' as const,
            stage: 'material' as const,
            homeServerIdentityId: 'srv_home_studio',
            profileId: 'studio',
            homeCredentialCommitted: true,
            recovery: 'retry_stage' as const,
            retry,
          };
        });
        const childCalls: string[][] = [];

        await handleSetupCommand(['--skip-daemon', '--skip-providers'], {
          readCredentialsFn: async () => null,
          readMachineRegistrationFn: async () => ({}),
          isInteractiveTerminalFn: () => true,
          promptInputFn: async (prompt) => {
            if (prompt.includes('How would you like to set up this computer?')) return 'f';
            if (prompt.includes('Retry the Home material check')) return 'r';
            return '';
          },
          runAccountServiceHomeEntryFn: accountServiceEntry,
          runHappyCliStepFn: async (argv) => {
            childCalls.push([...argv]);
            return 0;
          },
        });

        expect(accountServiceEntry).toHaveBeenCalledOnce();
        expect(retry).toHaveBeenCalledOnce();
        expect(childCalls).toEqual([]);
      });
    });

    it('stops when the person exits the Home material check', async () => {
      await withTempDir('happier-setup-account-service-material-exit-', async (homeDir) => {
        envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
        const { handleSetupCommand } = await importHandleSetupCommand();
        const prompts: string[] = [];
        const laterWork: string[] = [];

        await handleSetupCommand(['--skip-providers'], {
          readCredentialsFn: async () => null,
          readMachineRegistrationFn: async () => ({}),
          isInteractiveTerminalFn: () => true,
          promptInputFn: async (prompt) => {
            prompts.push(prompt);
            return prompt.includes('How would you like to set up this computer?') ? 'f' : 'x';
          },
          runAccountServiceHomeEntryFn: async () => ({
            kind: 'failure',
            stage: 'material',
            homeServerIdentityId: 'srv_home_studio',
            profileId: 'studio',
            homeCredentialCommitted: true,
            recovery: 'retry_stage',
            retry: async () => {
              laterWork.push('retry');
              return { kind: 'failed' };
            },
          }),
          prepareServerSelectionFromArgsFn: async () => {
            laterWork.push('select');
            return { rest: ['--skip-providers'], profileId: 'studio' };
          },
          useHomeProfileFn: async (profileId) => {
            laterWork.push('focus');
            return { id: profileId } as never;
          },
          isUserServiceManagerAvailableFn: () => true,
          readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance(),
          runHappyCliStepFn: async (argv) => {
            laterWork.push(argv.join(' '));
            return 0;
          },
        });

        expect(prompts.filter((prompt) => prompt.includes('Retry the Home material check'))).toHaveLength(1);
        expect(prompts).toHaveLength(2);
        expect(laterWork).toEqual([]);
        expect(process.exitCode).toBe(1);
      });
    });

    it('stops when the person declines the service replacement after entering the Home', async () => {
      await withTempDir('happier-setup-account-service-replacement-declined-', async (homeDir) => {
        envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://old-home.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
        const { handleSetupCommand } = await importHandleSetupCommand();
        const prompts: string[] = [];
        const laterWork: string[] = [];

        await handleSetupCommand(['--skip-providers'], {
          readCredentialsFn: async () => null,
          readMachineRegistrationFn: async () => ({}),
          isInteractiveTerminalFn: () => true,
          promptInputFn: async (prompt) => {
            prompts.push(prompt);
            return prompt.includes('How would you like to set up this computer?') ? 'f' : 'n';
          },
          runAccountServiceHomeEntryFn: async (input) => await runCliAccountServiceHomeEntry({
            service: { endpoint: 'https://accounts.example.test' },
            existingAuthentication: {
              kind: 'authenticated',
              target: { endpoint: 'https://accounts.example.test', serverIdentityId: 'srv_accounts' },
              credential: { token: 'account-service-token' },
            },
          }, {
            authenticateExactMethod: async () => ({ kind: 'failed' }),
            runDirectoryJourney: async () => ({
              kind: 'home_entered', homeServerIdentityId: 'srv_new_home', profileId: 'new-home', selection: 'sole',
            }),
            openSelectedHome: async ({ profileId }) => {
              const { addServerProfile } = await import('@/server/serverProfiles');
              await addServerProfile({ name: profileId, serverUrl: 'https://new-home.example.test',
                webappUrl: 'https://new-home.example.test', use: true });
              return { kind: 'opened' };
            },
            continueMachineAndService: input.continueMachineAndService!,
          }),
          prepareServerSelectionFromArgsFn: async () => {
            laterWork.push('select');
            return { rest: ['--skip-providers'], profileId: 'new-home' };
          },
          useHomeProfileFn: async (profileId) => {
            laterWork.push('focus');
            return { id: profileId } as never;
          },
          isUserServiceManagerAvailableFn: () => true,
          readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance({
            conflictingServices: [{
              label: 'com.happier.cli.daemon.stable.default',
              releaseChannel: 'stable',
              targetMode: 'pinned',
              running: true,
              serverUrl: 'https://other.example.test',
              happierHomeDir: homeDir,
            }],
            shouldPromptForServiceReplacement: true,
          }),
          runHappyCliStepFn: async (argv) => {
            laterWork.push(argv.join(' '));
            return 0;
          },
        });

        // The way to set up, then the one replacement question.
        expect(prompts).toHaveLength(2);
        expect(laterWork).toEqual([]);
        expect(process.exitCode).toBe(1);
        expect(stripAnsi(output.logs.join('\n'))).not.toContain('Finishing machine registration');
      });
    });

    it('asks again when stored credentials are rejected by the active relay', async () => {
      await withTempDir('happier-setup-relay-question-rejected-credentials-', async (homeDir) => {
        envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://relay.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
        validateStoredAuthTokenAgainstActiveServerMock.mockResolvedValue({ state: 'invalid', httpStatus: 401, reasonCode: 'not_authenticated' });
        const { handleSetupCommand } = await importHandleSetupCommand();

        const prompts: string[] = [];
        const calls: string[][] = [];
        const accountServiceEntry = vi.fn(async (input: CliAccountServiceSetupEntryInput) =>
          await completeAccountServiceHomeEntry(input));
        await handleSetupCommand(['--skip-daemon', '--skip-providers'], {
          applyServerSelectionFromArgs: async (args) => args.filter((arg) => arg !== '--server' && arg !== 'cloud'),
          readCredentialsFn: async () => ({ encryption: { type: 'legacy', secret: new Uint8Array([1]) }, token: 'rejected' } as any),
          readMachineRegistrationFn: async () => ({ machineId: 'mid_123', confirmedByServer: true }),
          isInteractiveTerminalFn: () => true,
          promptInputFn: async (prompt: string) => {
            prompts.push(prompt);
            return prompt.includes('How would you like to set up this computer?') ? 'f' : '';
          },
          runAccountServiceHomeEntryFn: accountServiceEntry,
          runHappyCliStepFn: async (argv) => {
            calls.push([...argv]);
            return 0;
          },
        });

        expect(stripAnsi(prompts.join('\n'))).toContain('How would you like to set up this computer?');
        expect(accountServiceEntry).toHaveBeenCalledTimes(1);
        expect(calls).toEqual([]);
      });
    });

    it('retains an unavailable active Home and never starts selection or authentication', async () => {
      await withTempDir('happier-setup-home-unavailable-', async (homeDir) => {
        envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://home.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
        validateStoredAuthTokenAgainstActiveServerMock.mockResolvedValue({
          state: 'unknown',
          httpStatus: null,
          reasonCode: 'timeout',
        });
        const { handleSetupCommand } = await importHandleSetupCommand();

        const selection = vi.fn(async (selectionArgs: string[]) => selectionArgs);
        const calls: string[][] = [];
        const prompts: string[] = [];
        const previousExitCode = process.exitCode;
        try {
          await handleSetupCommand(['--skip-daemon', '--skip-providers'], {
            applyServerSelectionFromArgs: selection,
            readCredentialsFn: async () => ({
              encryption: null,
              token: 'stored-token',
              credentialProvenance: 'stored_session',
            }),
            readMachineRegistrationFn: async () => ({ machineId: 'machine-confirmed', confirmedByServer: true }),
            isInteractiveTerminalFn: () => true,
            promptInputFn: async (prompt) => {
              prompts.push(prompt);
              return '';
            },
            runHappyCliStepFn: async (argv) => {
              calls.push([...argv]);
              return 0;
            },
          });

          expect(selection).not.toHaveBeenCalled();
          expect(calls).toEqual([]);
          expect(stripAnsi(output.logs.join('\n'))).toContain('did not answer');
          expect(stripAnsi(output.logs.join('\n'))).toContain('Stored sign-in was kept');
          expect(stripAnsi(prompts.join('\n'))).not.toContain('How would you like to set up this computer?');
          expect(process.exitCode).toBe(1);
        } finally {
          process.exitCode = previousExitCode;
        }
      });
    });

    it('uses the default Account Service without installing a relay on this computer', async () => {
      await withTempDir('happier-setup-relay-question-this-computer-', async (homeDir) => {
        envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'http://127.0.0.1:3005', HAPPIER_ACTIVE_SERVER_ID: undefined });
        const { handleSetupCommand } = await importHandleSetupCommand();

        const calls: string[][] = [];
        const prompts: string[] = [];
        await handleSetupCommand(
          ['--skip-providers'],
          {
            applyServerSelectionFromArgs: async (args) => args,
            readCredentialsFn: async () => null,
            readMachineRegistrationFn: async () => ({}),
            isInteractiveTerminalFn: () => true,
            promptInputFn: async (prompt: string) => {
              prompts.push(prompt);
              return prompt.includes('How would you like to set up this computer?') ? 'f' : '';
            },
            runAccountServiceHomeEntryFn: async (input) => await completeAccountServiceHomeEntry(input),
            isUserServiceManagerAvailableFn: () => true,
            readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance({
              targetServerUrl: 'http://127.0.0.1:3005',
            }),
            runHappyCliStepFn: async (argv) => {
              calls.push([...argv]);
              return 0;
            },
          },
        );

        const asked = stripAnsi(prompts.join('\n'));
        expect(asked).toContain('How would you like to set up this computer?');
        expect(calls).toEqual([
          ['service', 'install'],
          ['service', 'start'],
        ]);
      });
    });

    it('runs the Account Service post-focus continuation before success and stops when service setup fails', async () => {
      await withTempDir('happier-setup-account-service-continuation-', async (homeDir) => {
        envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://old-home.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
        const { handleSetupCommand } = await importHandleSetupCommand();
        const childCalls: string[][] = [];
        const accountServiceEntry = vi.fn(async (input: Parameters<typeof import('@/auth/accountService/cliAccountServiceSetupEntry').runCliAccountServiceSetupEntry>[0]) => {
          const { addServerProfile } = await import('@/server/serverProfiles');
          await addServerProfile({ name: 'new-home', serverUrl: 'https://new-home.example.test',
            webappUrl: 'https://new-home.example.test', use: true });
          const continued = await input.continueMachineAndService!({
            homeServerIdentityId: 'srv_new_home',
            profileId: 'new-home',
          });
          return continued.kind === 'continued'
            ? { kind: 'home_entered' as const, homeServerIdentityId: 'srv_new_home', profileId: 'new-home', selection: 'sole' as const }
            : continued;
        });

        await handleSetupCommand(['--skip-providers'], {
          readCredentialsFn: async () => null,
          readMachineRegistrationFn: async () => ({}),
          isInteractiveTerminalFn: () => true,
          promptInputFn: async (prompt) => prompt.includes('How would you like to set up this computer?') ? 'f' : '',
          runAccountServiceHomeEntryFn: accountServiceEntry,
          isUserServiceManagerAvailableFn: () => true,
          readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance({
            targetServerUrl: 'https://new-home.example.test',
          }),
          runHappyCliStepFn: async (argv) => {
            childCalls.push([...argv]);
            return 23;
          },
        });

        expect(accountServiceEntry).toHaveBeenCalledOnce();
        expect(childCalls).toEqual([['service', 'install']]);
        expect(process.exitCode).toBe(23);
        expect(stripAnsi(output.logs.join('\n'))).not.toContain('Setup complete.');
      });
    });

    it('retargets the committed Home and repairs machine registration after a committed enter failure', async () => {
      await withTempDir('happier-setup-account-service-committed-enter-failure-', async (homeDir) => {
        envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://old-home.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
        const { handleSetupCommand } = await importHandleSetupCommand();
        const preparedSelections: string[][] = [];
        const childCalls: string[][] = [];
        const focusedProfiles: string[] = [];

        await handleSetupCommand(['--skip-providers'], {
          readCredentialsFn: async () => null,
          readMachineRegistrationFn: async () => ({}),
          isInteractiveTerminalFn: () => true,
          promptInputFn: async (prompt) => prompt.includes('How would you like to set up this computer?') ? 'f' : '',
          runAccountServiceHomeEntryFn: async () => ({
            kind: 'failure',
            stage: 'enter',
            homeServerIdentityId: 'srv_new_home',
            profileId: 'new-home',
            homeCredentialCommitted: true,
            recovery: 'retry_stage',
          }),
          prepareServerSelectionFromArgsFn: async (selectionArgs) => {
            preparedSelections.push([...selectionArgs]);
            return { rest: ['--skip-providers'], profileId: 'new-home' };
          },
          useHomeProfileFn: async (profileId) => {
            focusedProfiles.push(profileId);
            return { id: profileId } as never;
          },
          isUserServiceManagerAvailableFn: () => true,
          readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance(),
          runHappyCliStepFn: async (argv) => {
            childCalls.push([...argv]);
            return 0;
          },
        });

        const rendered = stripAnsi(output.logs.join('\n'));
        expect(rendered).toContain('This Home is connected. Finishing machine registration for it now.');
        expect(rendered).not.toContain('Aborted.');
        expect(rendered).not.toContain('Setup could not enter a Home.');
        // The committed Home is the retargeted destination, so the repair runs
        // against it instead of re-entering Home selection.
        expect(preparedSelections).toEqual([['--server', 'new-home', '--skip-providers']]);
        expect(childCalls.some(([command, sub]) => command === 'auth' && sub === 'login')).toBe(true);
        expect(focusedProfiles).toEqual(['new-home']);
      });
    });

    it('fails closed instead of duplicating post-focus continuation outside the Account Service owner', async () => {
      await withTempDir('happier-setup-account-service-missing-continuation-', async (homeDir) => {
        envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://old-home.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
        const { handleSetupCommand } = await importHandleSetupCommand();
        const childSteps = vi.fn(async () => 0);

        await handleSetupCommand(['--skip-providers'], {
          readCredentialsFn: async () => null,
          readMachineRegistrationFn: async () => ({}),
          isInteractiveTerminalFn: () => true,
          promptInputFn: async (prompt) => prompt.includes('How would you like to set up this computer?') ? 'f' : '',
          runAccountServiceHomeEntryFn: async () => ({
            kind: 'home_entered',
            homeServerIdentityId: 'srv_new_home',
            profileId: 'new-home',
            selection: 'sole',
          }),
          isUserServiceManagerAvailableFn: () => true,
          readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance(),
          runHappyCliStepFn: childSteps,
        });

        expect(childSteps).not.toHaveBeenCalled();
        expect(process.exitCode).toBe(1);
        expect(stripAnsi(output.logs.join('\n'))).not.toContain('Setup complete.');
      });
    });

    it('lets the Account Service owner reuse its persisted custom selection without a Cloud override', async () => {
      await withTempDir('happier-setup-relay-question-cloud-', async (homeDir) => {
        envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://relay.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
        const { handleSetupCommand } = await importHandleSetupCommand();

        const selectionArgs: string[][] = [];
        const calls: string[][] = [];
        const endpoint = 'https://accounts.company.example';
        const serverIdentityId = 'srv_company_account_service';
        const session = createCliAccountServiceSessionOwner({ happyHomeDir: homeDir });
        await session.selectService({
          endpoint,
          canonicalServerUrl: endpoint,
          serverIdentityId,
          advertisedMethods: { keyLoginAvailable: true, oauthProviderIds: [], preferredProvisionProviderId: null },
        });
        const accountServiceEntry = vi.fn(completeAccountServiceHomeEntry);
        await handleSetupCommand(
          ['--skip-providers'],
          {
            applyServerSelectionFromArgs: async (args) => {
              selectionArgs.push([...args]);
              return args.filter((arg) => arg !== '--server' && arg !== 'cloud');
            },
            readCredentialsFn: async () => null,
            readMachineRegistrationFn: async () => ({}),
            isInteractiveTerminalFn: () => true,
            promptInputFn: async (prompt: string) => (prompt.includes('How would you like to set up this computer?') ? 'f' : ''),
            runAccountServiceHomeEntryFn: accountServiceEntry,
            isUserServiceManagerAvailableFn: () => true,
            readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance(),
            runHappyCliStepFn: async (argv) => {
              calls.push([...argv]);
              return 0;
            },
          },
        );

        expect(selectionArgs).toEqual([]);
        expect(accountServiceEntry).toHaveBeenCalledWith(expect.not.objectContaining({ endpoint: expect.anything() }));
        expect(calls).toEqual([
          ['service', 'install'],
          ['service', 'start'],
        ]);
      });
    });

    it('uses the built-in sign-in service for fresh no-target discovery regardless of the focused Home', async () => {
      await withTempDir('happier-setup-fresh-service-default-', async (homeDir) => {
        envScope.patch({
          HAPPIER_HOME_DIR: homeDir,
          HAPPIER_SERVER_URL: 'https://personal-home.example.test',
          HAPPIER_ACTIVE_SERVER_ID: 'personal-home',
        });
        const { handleSetupCommand } = await importHandleSetupCommand();
        const accountServiceEntry = vi.fn(async (input: CliAccountServiceSetupEntryInput) =>
          await completeAccountServiceHomeEntry(input, {
            homeServerIdentityId: 'srv_home',
            profileId: 'home',
            selection: 'sole',
          }));

        await handleSetupCommand(['--skip-providers'], {
          readCredentialsFn: async () => null,
          readMachineRegistrationFn: async () => ({}),
          isInteractiveTerminalFn: () => true,
          promptInputFn: async (prompt) => prompt.includes('How would you like to set up this computer?') ? 'f' : '',
          runAccountServiceHomeEntryFn: accountServiceEntry,
          isUserServiceManagerAvailableFn: () => true,
          readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance(),
          runHappyCliStepFn: async () => 0,
        });

        expect(accountServiceEntry).toHaveBeenCalledWith(expect.objectContaining({
          context: { kind: 'none' },
        }));
        expect(accountServiceEntry).toHaveBeenCalledWith(expect.not.objectContaining({ endpoint: expect.anything() }));
      });
    });

    it('threads caller cancellation through Account Service entry but not its post-focus continuation', async () => {
      await withTempDir('happier-setup-signal-', async (homeDir) => {
        envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev' });
        const { handleSetupCommand } = await importHandleSetupCommand();
        const controller = new AbortController();
        const accountServiceEntry = vi.fn(async (input: CliAccountServiceSetupEntryInput) =>
          await completeAccountServiceHomeEntry(input, {
            homeServerIdentityId: 'srv_home',
            profileId: 'home',
            selection: 'sole',
          }));
        const childSteps = vi.fn(async () => 0);

        await handleSetupCommand(['--skip-providers'], {
          readCredentialsFn: async () => null,
          readMachineRegistrationFn: async () => ({}),
          isInteractiveTerminalFn: () => true,
          promptInputFn: async (prompt) => prompt.includes('How would you like to set up this computer?') ? 'f' : '',
          runAccountServiceHomeEntryFn: accountServiceEntry,
          isUserServiceManagerAvailableFn: () => true,
          readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance(),
          runHappyCliStepFn: childSteps,
        }, controller.signal);

        expect(accountServiceEntry).toHaveBeenCalledWith(expect.objectContaining({ signal: controller.signal }));
        expect(childSteps).toHaveBeenCalledWith(expect.any(Array), expect.not.objectContaining({ signal: expect.anything() }));
      });
    });

    it('does not enter the legacy relay chooser when setup has no explicit target', async () => {
      await withTempDir('happier-setup-relay-question-existing-', async (homeDir) => {
        envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
        const { handleSetupCommand } = await importHandleSetupCommand();

        const applyServerSelectionFromArgs = vi.fn(async (args: string[]) => args);
        const calls: string[][] = [];
        await handleSetupCommand(
          ['--skip-providers'],
          {
            applyServerSelectionFromArgs,
            readCredentialsFn: async () => null,
            readMachineRegistrationFn: async () => ({}),
            isInteractiveTerminalFn: () => true,
            promptInputFn: async (prompt: string) => {
              if (prompt.includes('How would you like to set up this computer?')) return 'f';
              if (stripAnsi(prompt).includes('Relay URL')) return 'https://relay.example.test';
              return '';
            },
            runAccountServiceHomeEntryFn: async (input) => await completeAccountServiceHomeEntry(input),
            isUserServiceManagerAvailableFn: () => true,
            readBackgroundServiceSetupGuidanceFn: async () => createBackgroundServiceSetupGuidance(),
            runHappyCliStepFn: async (argv) => {
              calls.push([...argv]);
              return 0;
            },
          },
        );

        expect(applyServerSelectionFromArgs).not.toHaveBeenCalled();
        expect(calls).toEqual([
          ['service', 'install'],
          ['service', 'start'],
        ]);
      });
    });

    it('does not ask when the relay was named on the command line', async () => {
      await withTempDir('happier-setup-relay-question-skipped-', async (homeDir) => {
        envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.happier.dev', HAPPIER_ACTIVE_SERVER_ID: undefined });
        const { handleSetupCommand } = await importHandleSetupCommand();

        const prompts: string[] = [];
        const calls: string[][] = [];
        await handleSetupCommand(
          ['--relay-url', 'https://relay.example.test', '--skip-daemon', '--skip-providers'],
          {
            applyServerSelectionFromArgs: async () => ['--skip-daemon', '--skip-providers'],
            readCredentialsFn: async () => null,
            readMachineRegistrationFn: async () => ({}),
            isInteractiveTerminalFn: () => true,
            promptInputFn: async (prompt: string) => {
              prompts.push(prompt);
              return '';
            },
            runHappyCliStepFn: async (argv) => {
              calls.push([...argv]);
              return 0;
            },
          },
        );

        expect(stripAnsi(prompts.join('\n'))).not.toContain('How would you like to set up this computer?');
        expect(calls).toEqual([['auth', 'login', '--wait-timeout', '300', '--no-daemon-start']]);
      });
    });

    it('does not ask when this computer already has an account on its active relay', async () => {
      await withTempDir('happier-setup-relay-question-already-signed-in-', async (homeDir) => {
        envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://relay.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
        const { handleSetupCommand } = await importHandleSetupCommand();

        const prompts: string[] = [];
        await handleSetupCommand(
          ['--skip-daemon', '--skip-providers'],
          {
            applyServerSelectionFromArgs: async (args) => args,
            readCredentialsFn: async () => ({ encryption: { type: 'legacy', secret: new Uint8Array([1]) }, token: 't' } as any),
            readMachineRegistrationFn: async () => ({ machineId: 'mid_123', confirmedByServer: true }),
            isInteractiveTerminalFn: () => true,
            promptInputFn: async (prompt: string) => {
              prompts.push(prompt);
              return '';
            },
            runHappyCliStepFn: async () => 0,
          },
        );

        expect(stripAnsi(prompts.join('\n'))).not.toContain('How would you like to set up this computer?');
      });
    });

    it('keeps the authenticated relay when only this machine still needs registration', async () => {
      await withTempDir('happier-setup-relay-question-machine-registration-', async (homeDir) => {
        envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://relay.example.test', HAPPIER_ACTIVE_SERVER_ID: undefined });
        const { handleSetupCommand } = await importHandleSetupCommand();

        const prompts: string[] = [];
        const calls: string[][] = [];
        await handleSetupCommand(
          ['--skip-daemon', '--skip-providers'],
          {
            applyServerSelectionFromArgs: async (selectionArgs) => {
              throw new Error(`relay selection should not run: ${selectionArgs.join(' ')}`);
            },
            readCredentialsFn: async () => ({ encryption: { type: 'legacy', secret: new Uint8Array([1]) }, token: 't' } as any),
            readMachineRegistrationFn: async () => ({}),
            isInteractiveTerminalFn: () => true,
            promptInputFn: async (prompt: string) => {
              prompts.push(prompt);
              return '';
            },
            runHappyCliStepFn: async (argv) => {
              calls.push([...argv]);
              return 0;
            },
          },
        );

        expect(stripAnsi(prompts.join('\n'))).not.toContain('How would you like to set up this computer?');
        expect(calls).toEqual([['auth', 'login', '--wait-timeout', '300', '--no-daemon-start']]);
      });
    });

    it('does not offer relay-access providers during default Account Service entry', async () => {
      await withTempDir('happier-setup-relay-access-offer-', async (homeDir) => {
        envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
        const { handleSetupCommand } = await importHandleSetupCommand();

        const calls: string[][] = [];
        const prompts: string[] = [];
        await handleSetupCommand(
          ['--skip-daemon', '--skip-providers'],
          {
            applyServerSelectionFromArgs: async (args) => args,
            readCredentialsFn: async () => null,
            readMachineRegistrationFn: async () => ({}),
            isInteractiveTerminalFn: () => true,
            promptInputFn: async (prompt: string) => {
              prompts.push(prompt);
              if (prompt.includes('How would you like to set up this computer?')) return 'f';
              if (prompt.includes('How should your phone reach this relay?')) return 'tailscaleServe';
              return '';
            },
            runAccountServiceHomeEntryFn: async (input) => await completeAccountServiceHomeEntry(input),
            runHappyCliStepFn: async (argv) => {
              calls.push([...argv]);
              return 0;
            },
          },
        );

        expect(stripAnsi(prompts.join('\n'))).not.toContain('How should your phone reach this relay?');
        expect(stripAnsi(prompts.join('\n'))).not.toContain('Tailscale Funnel');
        expect(calls).toEqual([]);
      });
    });
  });

  /**
   * `happier setup plan` is a dry run: it prints what setup WOULD do. Resolving the
   * requested relay must therefore stay read-only — no settings write, no
   * process-wide env write — while still reporting the relay the real run would use.
   */
  describe('plan mode is side-effect free', () => {
    async function seedServerProfile(params: Readonly<{ name: string; serverUrl: string; use: boolean }>): Promise<void> {
      reloadConfiguration();
      const { upsertServerProfileByUrl } = await import('@/server/serverProfiles');
      await upsertServerProfileByUrl({
        name: params.name,
        serverUrl: params.serverUrl,
        webappUrl: params.serverUrl,
        use: params.use,
      });
    }

    const ACTIVE_HOME_ENV = {
      HAPPIER_SERVER_URL: undefined,
      HAPPIER_LOCAL_SERVER_URL: undefined,
      HAPPIER_PUBLIC_SERVER_URL: undefined,
      HAPPIER_WEBAPP_URL: undefined,
      HAPPIER_ACTIVE_SERVER_ID: undefined,
    } as const;

    function signInToken(account: string, expiresInSeconds: number): string {
      const claims = { sub: account, sid: `sign-in-${account}`, session: 'paired-terminal', exp: Math.floor(Date.now() / 1000) + expiresInSeconds };
      return `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
    }

    /** Saves a Home this computer is signed in to and registered with; returns its credential file. */
    async function seedSignedInHome(params: Readonly<{
      name: string; serverUrl: string; use: boolean; token: string; refreshCredential?: string;
    }>): Promise<string> {
      await seedServerProfile(params);
      reloadConfiguration();
      const { getServerProfile } = await import('@/server/serverProfiles');
      const { writeStoredCredentialsForServerId } = await import('@/persistence');
      const { updateMachineRegistration } = await import('@/daemon/machineIdentity/machineRegistrationStore');
      const profile = await getServerProfile(params.name);
      await writeStoredCredentialsForServerId(profile.id, {
        token: params.token,
        encryption: null,
        ...(params.refreshCredential ? { refreshCredential: params.refreshCredential } : {}),
      });
      await updateMachineRegistration(() => ({ machineId: `machine-${params.name}`, confirmedByServer: true }), profile.id);
      return join(configuration.serversDir, profile.id, 'access.key');
    }

    async function withCountingHome(run: (home: Readonly<{ url: string; requests: string[] }>) => Promise<void>): Promise<void> {
      const requests: string[] = [];
      const server = createServer((request, response) => {
        requests.push(`${request.method} ${request.url}`);
        response.writeHead(503).end();
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      try {
        await run({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests });
      } finally {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    }

    async function planJson(args: readonly string[]): Promise<Readonly<{ relayUrl: string; steps: readonly Readonly<{ id: string }>[] }>> {
      const { handleSetupCommand } = await importHandleSetupCommand();
      output.restore();
      const jsonOutput = captureStdoutJsonOutput<{ data: { relayUrl: string; steps: readonly { id: string }[] } }>();
      try {
        await handleSetupCommand(['plan', ...args, '--json']);
        return jsonOutput.json().data;
      } finally {
        jsonOutput.restore();
        output = captureConsoleLogAndMuteStdout();
      }
    }

    it('plans signing in to a chosen Home without touching the active one, whose sign-in is due for renewal', async () => {
      await withTempDir('happier-setup-plan-unsigned-home-', async (homeDir) => {
        await withCountingHome(async (active) => {
          envScope.patch({ HAPPIER_HOME_DIR: homeDir, ...ACTIVE_HOME_ENV });
          const credentialFile = await seedSignedInHome({
            name: 'company', serverUrl: active.url, use: true, token: signInToken('company', 30), refreshCredential: 'hpr1.signin.company',
          });
          await seedServerProfile({ name: 'staging', serverUrl: 'https://staging.example.test', use: false });
          const files = [join(homeDir, 'settings.json'), credentialFile];
          const before = await Promise.all(files.map((file) => readFile(file, 'utf8')));

          const plan = await planJson(['--server', 'staging']);

          expect(plan.relayUrl).toBe('https://staging.example.test');
          expect(plan.steps.map((step) => step.id)).toContain('auth_login');
          expect(active.requests).toEqual([]);
          expect(validateStoredAuthTokenAgainstActiveServerMock).not.toHaveBeenCalled();
          expect(await Promise.all(files.map((file) => readFile(file, 'utf8')))).toEqual(before);
        });
      });
    });

    it.each([
      ['its saved name', ['--server', 'staging']],
      ['its address', ['--home-url', 'https://staging.example.test']],
    ])('plans no sign-in for a Home named by %s when this computer is already signed in there', async (_label, target) => {
      await withTempDir('happier-setup-plan-signed-in-home-', async (homeDir) => {
        envScope.patch({ HAPPIER_HOME_DIR: homeDir, ...ACTIVE_HOME_ENV });
        await seedServerProfile({ name: 'company', serverUrl: 'https://company.example.test', use: true });
        const stagingToken = signInToken('staging', 86_400);
        await seedSignedInHome({ name: 'staging', serverUrl: 'https://staging.example.test', use: false, token: stagingToken });
        const validatedAgainst: string[] = [];
        validateStoredAuthTokenAgainstActiveServerMock.mockImplementation(async (token) => {
          validatedAgainst.push(`${configuration.serverUrl} ${token}`);
          return { state: 'valid', httpStatus: 200, accountId: 'staging' };
        });

        const plan = await planJson(target);

        expect(plan.steps.map((step) => step.id)).not.toContain('auth_login');
        expect(validatedAgainst).toEqual([`https://staging.example.test ${stagingToken}`]);
        expect(configuration.serverUrl).toBe('https://company.example.test');
        expect(process.env.HAPPIER_SERVER_URL).toBeUndefined();
      });
    });

    it.each([
      ['ends soon', 30, { state: 'valid', httpStatus: 200, accountId: 'company' }],
      ['has ended', -3_600, { state: 'invalid', httpStatus: 401, reasonCode: 'not_authenticated' }],
    ] as const)('plans no sign-in and renews nothing when the active sign-in %s but can be renewed', async (_label, expiresInSeconds, answer) => {
      await withTempDir('happier-setup-plan-active-home-', async (homeDir) => {
        await withCountingHome(async (active) => {
          envScope.patch({ HAPPIER_HOME_DIR: homeDir, ...ACTIVE_HOME_ENV });
          validateStoredAuthTokenAgainstActiveServerMock.mockResolvedValue(answer);
          const credentialFile = await seedSignedInHome({
            name: 'company', serverUrl: active.url, use: true, token: signInToken('company', expiresInSeconds), refreshCredential: 'hpr1.signin.company',
          });
          const before = await readFile(credentialFile, 'utf8');

          const plan = await planJson([]);

          expect(plan.steps.map((step) => step.id)).not.toContain('auth_login');
          expect(active.requests).toEqual([]);
          expect(await readFile(credentialFile, 'utf8')).toBe(before);
        });
      });
    });

    it('does not persist a relay switch when planning with --relay-url', async () => {
      await withTempDir('happier-setup-plan-no-persist-', async (homeDir) => {
        envScope.patch({
          HAPPIER_HOME_DIR: homeDir,
          HAPPIER_SERVER_URL: undefined,
          HAPPIER_LOCAL_SERVER_URL: undefined,
          HAPPIER_PUBLIC_SERVER_URL: undefined,
          HAPPIER_WEBAPP_URL: undefined,
          HAPPIER_ACTIVE_SERVER_ID: undefined,
        });
        await seedServerProfile({ name: 'company', serverUrl: 'https://company.example.test', use: true });

        const settingsFile = join(homeDir, 'settings.json');
        const settingsBefore = await readFile(settingsFile, 'utf8');
        const { handleSetupCommand } = await importHandleSetupCommand();
        await handleSetupCommand(['plan', '--relay-url', 'https://relay.example.test']);

        expect(await readFile(settingsFile, 'utf8')).toBe(settingsBefore);
        expect(process.env.HAPPIER_SERVER_URL).toBeUndefined();
        expect(process.env.HAPPIER_ACTIVE_SERVER_ID).toBeUndefined();
        expect(process.env.HAPPIER_WEBAPP_URL).toBeUndefined();

        const text = stripAnsi(output.logs.join('\n'));
        expect(text).toContain('https://relay.example.test');
      });
    });

    it('does not switch the active server profile when planning with --server', async () => {
      await withTempDir('happier-setup-plan-no-profile-switch-', async (homeDir) => {
        envScope.patch({
          HAPPIER_HOME_DIR: homeDir,
          HAPPIER_SERVER_URL: undefined,
          HAPPIER_LOCAL_SERVER_URL: undefined,
          HAPPIER_PUBLIC_SERVER_URL: undefined,
          HAPPIER_WEBAPP_URL: undefined,
          HAPPIER_ACTIVE_SERVER_ID: undefined,
        });
        await seedServerProfile({ name: 'company', serverUrl: 'https://company.example.test', use: true });
        await seedServerProfile({ name: 'staging', serverUrl: 'https://staging.example.test', use: false });

        const settingsFile = join(homeDir, 'settings.json');
        const settingsBefore = await readFile(settingsFile, 'utf8');
        const { handleSetupCommand } = await importHandleSetupCommand();
        await handleSetupCommand(['plan', '--server', 'staging']);

        expect(await readFile(settingsFile, 'utf8')).toBe(settingsBefore);
        expect(JSON.parse(settingsBefore).activeServerId).not.toBe('staging');

        // Resolution still happened: the plan reports the profile that a real run would select.
        const text = stripAnsi(output.logs.join('\n'));
        expect(text).toContain('https://staging.example.test');
      });
    });

    it('does not rewrite server environment variables when planning with --no-persist', async () => {
      await withTempDir('happier-setup-plan-no-env-write-', async (homeDir) => {
        envScope.patch({
          HAPPIER_HOME_DIR: homeDir,
          HAPPIER_SERVER_URL: undefined,
          HAPPIER_LOCAL_SERVER_URL: undefined,
          HAPPIER_PUBLIC_SERVER_URL: undefined,
          HAPPIER_WEBAPP_URL: undefined,
          HAPPIER_ACTIVE_SERVER_ID: undefined,
        });
        await seedServerProfile({ name: 'company', serverUrl: 'https://company.example.test', use: true });

        const settingsFile = join(homeDir, 'settings.json');
        const settingsBefore = await readFile(settingsFile, 'utf8');
        const { handleSetupCommand } = await importHandleSetupCommand();
        await handleSetupCommand(['plan', '--relay-url', 'https://relay.example.test', '--no-persist']);

        expect(process.env.HAPPIER_SERVER_URL).toBeUndefined();
        expect(process.env.HAPPIER_ACTIVE_SERVER_ID).toBeUndefined();
        expect(process.env.HAPPIER_WEBAPP_URL).toBeUndefined();
        expect(await readFile(settingsFile, 'utf8')).toBe(settingsBefore);

        const text = stripAnsi(output.logs.join('\n'));
        expect(text).toContain('https://relay.example.test');
      });
    });
  });
});
