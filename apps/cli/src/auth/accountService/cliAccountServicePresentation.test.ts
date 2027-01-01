import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { handleAuthServiceCommand } from '@/cli/commands/auth/service';
import { handleHomeCommand } from '@/cli/commands/home';
import { captureConsoleLogAndMuteStdout } from '@/testkit/logger/captureOutput';

import { resolveCliSelectedAccountServicePresentation } from './cliAccountServicePresentation';
import { createCliAccountServiceSessionOwner } from './cliAccountServiceSession';

const roots: string[] = [];
const originalHome = process.env.HAPPIER_HOME_DIR;

afterEach(async () => {
  vi.unstubAllGlobals();
  if (originalHome === undefined) delete process.env.HAPPIER_HOME_DIR;
  else process.env.HAPPIER_HOME_DIR = originalHome;
  reloadConfiguration();
  await Promise.all(roots.splice(0).map(async (root) => await rm(root, { recursive: true, force: true })));
});

describe('resolveCliSelectedAccountServicePresentation', () => {
  it.each([
    ['srv_accounts', 'Work Accounts', 'Work Accounts'],
    ['srv_accounts', undefined, 'accounts.example.test'],
    ['srv_different_accounts', undefined, null],
  ] as const)('presents identity %s with advertised name %s', async (identity, advertisedName, expectedName) => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-service-presentation-'));
    roots.push(happyHomeDir);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();
    const session = createCliAccountServiceSessionOwner({ happyHomeDir });
    await session.selectService({
      endpoint: 'https://accounts.example.test',
      serverIdentityId: 'srv_accounts',
      canonicalServerUrl: 'https://accounts.example.test',
      advertisedMethods: { keyLoginAvailable: true, oauthProviderIds: [], preferredProvisionProviderId: null },
    });
    vi.stubGlobal('fetch', async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(input instanceof Request ? input.url : input);
      expect(url.href).toBe('https://accounts.example.test/v1/features');
      return Response.json({
        features: {},
        capabilities: {
          serverIdentity: { serverIdentityId: identity },
          server: { canonicalServerUrl: 'https://accounts.example.test' },
          accountDirectory: { version: 1, homeDirectory: true, homeEnrollment: true, deviceApproval: true, homeLoginAssertion: { keyId: 'a'.repeat(64), publicKeyBase64Url: 'A'.repeat(2603) } },
        },
        ...(advertisedName ? { accountServicePresentation: { v: 1, displayName: advertisedName } } : {}),
      });
    });
    await expect(resolveCliSelectedAccountServicePresentation()).resolves.toEqual({
      displayName: expectedName,
      selection: {
        endpoint: 'https://accounts.example.test',
        serverIdentityId: 'srv_accounts',
        canonicalServerUrl: 'https://accounts.example.test',
      },
    });
    if (expectedName === 'accounts.example.test') {
      const output = captureConsoleLogAndMuteStdout();
      const originalExitCode = process.exitCode;
      try {
        process.exitCode = undefined;
        await handleAuthServiceCommand(['status']);
        expect(process.exitCode).toBeUndefined();
        expect(output.logs).toContain(`Selected sign-in service: ${expectedName}`);
        output.logs.length = 0;
        const setupReached = new Error('Reached local installation.');
        await expect(handleHomeCommand(['create'], {
          createRunner: () => { throw new Error('Expected local Home creation.'); },
          resolvePath: (path) => path,
          isInteractiveTerminal: () => false,
          promptInput: async () => { throw new Error('Unexpected terminal prompt.'); },
          sleep: async () => undefined,
          resolveDefaultChannel: () => 'stable',
          resolveSelectedAccountServicePresentation: resolveCliSelectedAccountServicePresentation,
          createPersonalHome: async () => { throw setupReached; },
          reconcileCreatedHome: async () => undefined,
        })).rejects.toBe(setupReached);
        expect(output.logs.join('\n')).toContain(`Your other devices find it through ${expectedName}`);
      } finally {
        process.exitCode = originalExitCode;
        output.restore();
      }
    }
  });
});
