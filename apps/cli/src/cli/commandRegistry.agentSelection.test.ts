import * as fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fastify from 'fastify';
import { ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { absentAccountPluginAvailabilityHttpResponse, readRequestedIntentPluginIds } from '@/testkit/http/accountPluginAvailability';
import { describe, expect, it, vi } from 'vitest';

import { BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS } from '@/plugins/projection/registry/sources/generatedBundledPluginManifests';

import {
  ensureMergedAgentCommandRegistryLoaded,
  findCommandDispatchDescriptor,
  isAgentCliCommandRoot,
} from './commandRegistry';

describe('Agent command declaration demand', () => {
  // Codex refers to Connected services declared by other bundled plugins.
  it('admits the selected bundled Agent against only its reference closure', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-agent-command-selection-'));
    const decode = vi.spyOn(fs, 'openSync');
    try {
      await ensureMergedAgentCommandRegistryLoaded({ happyHomeDir, commandRoot: 'codex' });
      const declarations = decode.mock.calls.filter(([path]) => /bundled-plugin-manifests[\\/]/.test(String(path)));
      const paths = declarations.map(([path]) => String(path));
      expect(BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.length).toBeGreaterThan(20);
      expect(paths.some(path => path.endsWith('codex.json'))).toBe(true);
      expect(paths.length).toBeGreaterThan(1);
      expect(paths.length).toBeLessThanOrEqual(4);
      expect(new Set(paths).size).toBe(paths.length);
      expect(findCommandDispatchDescriptor('codex')?.handler).toBeTypeOf('function');
      expect(isAgentCliCommandRoot('codex')).toBe(true);
      expect(isAgentCliCommandRoot('claude')).toBe(false);
    } finally {
      decode.mockRestore();
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });

  it('selects the canonical Agent from a command with a different manifest local ID', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-agent-command-selection-'));
    try {
      const registry = await ensureMergedAgentCommandRegistryLoaded({ happyHomeDir, commandRoot: 'ohmypi' });
      expect(registry.catalogEntriesById.ohMyPi?.cliSubcommand).toBe('ohmypi');
      expect(registry.catalogEntriesById.claude).toBeUndefined();
      expect(findCommandDispatchDescriptor('ohmypi')?.handler).toBeTypeOf('function');
    } finally {
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });

  it('leaves full discovery available after the selected read', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-agent-full-discovery-'));
    try {
      await ensureMergedAgentCommandRegistryLoaded({ happyHomeDir });
      expect(findCommandDispatchDescriptor('claude')?.handler).toBeTypeOf('function');
      expect(isAgentCliCommandRoot('claude')).toBe(true);
    } finally {
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });
});


describe('foreground Agent sign-in', () => {
  it.each(['renewable', 'refused', 'API token', 'requester', 'offline', 'disabled'] as const)(
    'handles a %s sign-in or census at foreground discovery', async (scenario) => {
      const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-agent-sign-in-'));
      const app = fastify();
      const events: string[] = [];
      const now = Math.floor(Date.now() / 1000);
      const bearer = (exp: number, account = 'account') => `e30.${Buffer.from(JSON.stringify({
        sub: account, sid: 'sign-in', session: 'paired-terminal', exp,
      })).toString('base64url')}.signature`;
      const current = bearer(now + 3_600);
      const renewed = bearer(now + 86_400);
      const requester = bearer(now + 3_600, 'requester');
      const apiToken = `hap_v1_11111111-1111-4111-8111-111111111111_${'A'.repeat(43)}`;
      app.post(ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1, async () => {
        events.push('renewal');
        return { token: renewed, refreshCredential: 'hpr1.signin.next' };
      });
      app.post(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'], async (request, reply) => {
        if (scenario === 'offline') {
          events.push('census disconnected');
          reply.hijack();
          request.raw.socket.destroy();
          return;
        }
        const selected = scenario === 'requester' ? requester : scenario === 'API token' ? apiToken : current;
        if (scenario === 'refused' || scenario === 'API token' || scenario === 'requester') {
          events.push(request.headers.authorization === `Bearer ${selected}` ? 'census refused' : 'wrong sign-in');
          return reply.code(401).send({ error: 'invalid_token' });
        }
        if (request.headers.authorization !== `Bearer ${scenario === 'renewable' ? renewed : current}`) {
          events.push('census refused');
          return reply.code(401).send({ error: 'invalid_token' });
        }
        events.push('census accepted');
        if (scenario === 'disabled') {
          const ids = readRequestedIntentPluginIds(request.body);
          return { availabilityCursor: 1, pluginIds: [], failedPluginIds: [], intentReads: ids.map(pluginId => ({ pluginId,
            response: { availabilityCursor: 1, hostingCapability: { enabled: false }, release: null,
              uiArtifacts: [], packageAssets: [], intent: pluginId === 'happier.agent.codex'
                ? { pluginId, desiredVersion: null, enabled: false, offlineUiHosting: 'disabled', writableCollections: [], revision: '1' }
                : null },
          })) };
        }
        return absentAccountPluginAvailabilityHttpResponse(`http://localhost${request.url}`, request.body)?.data;
      });
      const originalExitCode = process.exitCode;
      try {
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        vi.stubEnv('HAPPIER_HOME_DIR', happyHomeDir);
        vi.stubEnv('HAPPIER_SERVER_URL', origin);
        vi.stubEnv('HAPPIER_WEBAPP_URL', origin);
        vi.stubEnv('HAPPIER_TOKEN', scenario === 'API token' ? apiToken : undefined);
        vi.stubEnv('HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE', undefined);
        vi.resetModules();
        const { writeCredentialsTokenOnly } = await import('@/persistence');
        await writeCredentialsTokenOnly(scenario === 'renewable'
          ? { token: bearer(now - 3_600), refreshCredential: 'hpr1.signin.old' }
          : { token: current });
        if (scenario === 'requester') {
          const { configuration } = await import('@/configuration');
          const { createRequesterSessionCredentialCustody } = await import('@/daemon/sessionEncryption/requesterSessionCredentials');
          const sessionId = 'requester-session';
          const custody = await createRequesterSessionCredentialCustody({ happyHomeDir, sessionId,
            attribution: { serverId: configuration.activeServerId, accountId: 'requester',
              machineId: 'fixture-machine', installationId: 'fixture-installation' },
            credentials: { token: requester, encryption: null },
          });
          vi.stubEnv('HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE', custody.path);
          vi.stubEnv('HAPPIER_SESSION_REQUESTER_SESSION_ID', sessionId);
        }

        if (scenario === 'refused' || scenario === 'API token' || scenario === 'requester') {
          const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
          const { dispatchCli } = await import('./dispatch');
          await dispatchCli({ args: ['codex'], rawArgv: ['codex'], terminalRuntime: null });
          expect(events).toEqual(scenario === 'requester' ? ['census refused', 'census refused'] : ['census refused']);
          expect(process.exitCode).toBe(1);
          const diagnostic = stderr.mock.calls.flat().join(' ');
          expect(diagnostic.includes('auth login --force')).toBe(scenario === 'refused');
          expect(diagnostic.includes('HAPPIER_TOKEN')).toBe(scenario === 'API token');
          if (scenario === 'requester') expect(diagnostic.includes('signed in again')).toBe(false);
          return;
        }

        const { ensureMergedAgentCommandRegistryLoaded, findCommandDispatchDescriptor } = await import('./commandRegistry');
        const registry = await ensureMergedAgentCommandRegistryLoaded({ happyHomeDir, commandRoot: 'codex' });
        if (scenario === 'renewable') {
          expect(events).toEqual(['renewal', 'census accepted']);
          expect(registry.catalogEntriesById.codex?.cliSubcommand).toBe('codex');
          expect(findCommandDispatchDescriptor('codex')?.handler).toBeTypeOf('function');
        } else if (scenario === 'disabled') {
          expect(events).toEqual(['census accepted', 'census accepted']);
          expect(registry.unavailableAgentPluginsByBackendId?.codex?.code).toBe('plugin_disabled');
          expect(registry.catalogEntriesById.claude?.cliSubcommand).toBe('claude');
        } else {
          expect(events).toEqual(['census disconnected', 'census disconnected']);
          expect(registry.unavailableAgentPluginsByBackendId?.codex?.code).toBe('plugin_account_census_failed');
          expect(registry.foregroundCredentialRefusal).toBeUndefined();
        }
      } finally {
        process.exitCode = originalExitCode;
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        vi.resetModules();
        await app.close();
        await rm(happyHomeDir, { recursive: true, force: true });
      }
    },
  );
});
