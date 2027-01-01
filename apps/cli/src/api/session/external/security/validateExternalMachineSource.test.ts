import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { accountSettingsParse } from '@happier-dev/protocol';

import { configuration, reloadConfiguration } from '@/configuration';
import { addServerProfile, adoptServerProfileHomeConnectionDescriptor, resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { resolveConnectedServiceMaterializedHomeRoot } from '@/daemon/connectedServices/catalogHooks';
import { readCurrentCatalogHook } from '@/agent/catalog/runtimeEntry';
import { materializeConfiguredExternalSessionSourceCandidates } from '@/session/external/configuredSourceMaterializer';
import { readConfiguredExternalSessionSettings } from '@/session/external/configuredSourceSettings';
import {
  resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';

import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createAccountPluginSettingsRecordStorage } from '@/plugins/runtime/context/accountPluginSettingsRecordStorage';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';

import { validateExternalMachineSource } from './validateExternalMachineSource';

describe('validateExternalMachineSource', () => {
  let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;

  let scopedOpenCodeEndpoints: Readonly<Record<string, string>> | undefined;

  beforeAll(async () => {
    const accountSettingsRecordAdapter = createAccountPluginSettingsRecordStorage({
      readCredentials: async () => ({ token: 'fixture-account-token', encryption: null }),
      isCurrentAccount: () => true,
      resolveBaseUrl: () => 'https://external-admission.test',
      http: {
        get: async (url: string) => ({ status: 200, data: url.endsWith('/encryption')
          ? { mode: 'plain', updatedAt: 1 }
          : scopedOpenCodeEndpoints
            ? { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, values: {
              opencodeServerBaseUrlByServerIdV1: scopedOpenCodeEndpoints,
            } } } }
            : { status: 'absent' },
        }),
        post: vi.fn(),
      },
    });
    runtime = await createAdmittedPluginRuntimeFixture({
      controller: pluginReloadController,
      runtimeOptions: {
        accountSettingsRecordAdapter,
        pluginIds: [
          'happier.agent.claude',
          'happier.agent.codex',
          'happier.agent.ohmypi',
          'happier.agent.opencode',
        ],
      },
    });
    const materializedRoot = await readCurrentCatalogHook('codex', entry => resolveConnectedServiceMaterializedHomeRoot('codex', {
      activeServerDir: configuration.activeServerDir, serviceId: 'openai-codex', profileId: 'profile-1',
    }, entry));
    if (!materializedRoot) throw new Error('Expected the admitted Codex home');
    // vitestSetup owns this worker's default Home and removes it after the suite.
    mkdirSync(join(materializedRoot, 'sessions'), { recursive: true });
  });

  afterAll(async () => {
    await runtime?.dispose();
  });

  afterEach(() => {
    scopedOpenCodeEndpoints = undefined;
    vi.unstubAllEnvs();
    resetActiveAccountSettingsSnapshotForTests();
  });

  /**
   * A real listener, because the host supervises an attach service and health
   * probes the address before the Agent leaf ever canonicalizes the source. A
   * dead address makes every one of these cases wait out the 15s invocation
   * deadline instead of reaching the rule under test.
   */
  async function listenOnLoopback(): Promise<Readonly<{
    baseUrl: string;
    received: readonly string[];
    close(): Promise<void>;
  }>> {
    const received: string[] = [];
    const server = createServer((request, response) => {
      received.push(`${request.method ?? 'GET'} ${request.url ?? ''}`);
      response.writeHead(200, { 'content-type': 'application/json' });
      // Auto attach requires the V1 health marker; a successful array response
      // is not an OpenCode readiness contract.
      response.end(request.url === '/global/health' ? JSON.stringify({ healthy: true }) : '[]');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    return Object.freeze({
      baseUrl: `http://127.0.0.1:${port}`,
      get received(): readonly string[] {
        return received;
      },
      close: () => new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
    });
  }

  function publishAgentSettings(settings: Readonly<Record<string, unknown>>): void {
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: accountSettingsParse(settings),
      rawSettings: settings,
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: 'external-source-admission',
    });
  }

  it('rejects Codex connectedService source ids with path traversal segments', async () => {
    await expect(
      validateExternalMachineSource({
        agentId: 'codex',
        source: {
          kind: 'codexHome',
          home: 'connectedService',
          connectedServiceId: '../escape',
        },
        env: {},
      }),
    ).resolves.toMatchObject({
      ok: false,
      errorCode: 'invalid_request',
      error: 'external_session_source_invalid',
    });
  });

  it('stamps the host-materialized connected home onto a raw machine call that omits homePath', async () => {
    const materializedRoot = await readCurrentCatalogHook('codex', entry => resolveConnectedServiceMaterializedHomeRoot('codex', {
      activeServerDir: configuration.activeServerDir,
      serviceId: 'openai-codex',
      profileId: 'profile-1',
    }, entry));
    if (!materializedRoot) {
      throw new Error('Codex connected-service materialized home is unavailable in the test catalog');
    }

    await expect(
      validateExternalMachineSource({
        agentId: 'codex',
        source: {
          kind: 'codexHome',
          home: 'connectedService',
          connectedServiceId: 'openai-codex',
          connectedServiceProfileId: 'profile-1',
        },
        env: {},
      }),
    ).resolves.toMatchObject({
      ok: true,
      source: {
        kind: 'codexHome',
        home: 'connectedService',
        connectedServiceId: 'openai-codex',
        connectedServiceProfileId: 'profile-1',
        homePath: materializedRoot,
      },
    });
  });

  it('rejects a raw connected-service machine call whose homePath does not match the materialized root', async () => {
    await expect(
      validateExternalMachineSource({
        agentId: 'codex',
        source: {
          kind: 'codexHome',
          home: 'connectedService',
          connectedServiceId: 'openai-codex',
          connectedServiceProfileId: 'profile-1',
          homePath: '/tmp/elsewhere/codex-home',
        },
        env: {},
      }),
    ).resolves.toMatchObject({
      ok: false,
      errorCode: 'invalid_request',
      error: 'external_session_source_invalid',
    });
  });

  it('fills the configured Codex home path when the user source omits it', async () => {
    vi.stubEnv('CODEX_HOME', '/tmp/codex-home');
    await expect(
      validateExternalMachineSource({
        agentId: 'codex',
        source: {
          kind: 'codexHome',
          home: 'user',
        },
        env: process.env,
      }),
    ).resolves.toMatchObject({
      ok: true,
      source: {
        kind: 'codexHome',
        home: 'user',
        homePath: '/tmp/codex-home',
      },
    });
  });

  it('rejects Codex user homePath overrides that do not match the configured home', async () => {
    await expect(
      validateExternalMachineSource({
        agentId: 'codex',
        source: {
          kind: 'codexHome',
          home: 'user',
          homePath: '/tmp/other-codex-home',
        },
        env: {
          CODEX_HOME: join(homedir(), '.codex'),
        } as NodeJS.ProcessEnv,
      }),
    ).rejects.toMatchObject({
      name: 'ExternalSessionProviderFailureError',
      code: 'source_invalid',
      operation: 'resolveSource',
      retryable: false,
    });
  });

  it('fills the configured ohMyPi agent dir when the source omits it', async () => {
    vi.stubEnv('PI_CODING_AGENT_DIR', '/tmp/omp-agent');
    await expect(
      validateExternalMachineSource({
        agentId: 'ohMyPi',
        source: {
          kind: 'ohMyPiAgentDir',
        },
        env: process.env,
      }),
    ).resolves.toMatchObject({
      ok: true,
      source: {
        kind: 'ohMyPiAgentDir',
        agentDir: '/tmp/omp-agent',
      },
    });
  });

  it('rejects ohMyPi agentDir overrides that do not match the configured agent dir', async () => {
    await expect(
      validateExternalMachineSource({
        agentId: 'ohMyPi',
        source: {
          kind: 'ohMyPiAgentDir',
          agentDir: '/tmp/other-omp-agent',
        },
        env: {
          PI_CODING_AGENT_DIR: '/tmp/omp-agent',
        } as NodeJS.ProcessEnv,
      }),
    ).rejects.toMatchObject({
      name: 'ExternalSessionProviderFailureError',
      code: 'source_invalid',
      operation: 'resolveSource',
      retryable: false,
    });
  });

  it('rejects malformed OpenCode baseUrl values with a typed provider failure', async () => {
    await expect(
      validateExternalMachineSource({
        agentId: 'opencode',
        source: {
          kind: 'opencodeServer',
          baseUrl: 'not a url',
        },
        env: {} as NodeJS.ProcessEnv,
      }),
    ).rejects.toMatchObject({
      name: 'ExternalSessionProviderFailureError',
      code: 'source_invalid',
      operation: 'resolveSource',
      retryable: false,
    });
  });
  it('rejects Claude configDir overrides that do not match the configured config dir', async () => {
    await expect(
      validateExternalMachineSource({
        agentId: 'claude',
        source: {
          kind: 'claudeConfig',
          configDir: '/tmp/other-claude-config',
        },
        env: {
          CLAUDE_CONFIG_DIR: join(homedir(), '.claude'),
        } as NodeJS.ProcessEnv,
      }),
    ).rejects.toMatchObject({
      name: 'ExternalSessionProviderFailureError',
      code: 'source_invalid',
      operation: 'resolveSource',
      retryable: false,
    });
  });

  /** 0.2 recorded a direct Session on a connected account with that account's own home as the plain Claude source. */
  describe('a connected Claude home recorded by 0.2', () => {
    const homes = () => join(configuration.activeServerDir, 'daemon', 'connected-services', 'homes', 'claude-subscription');
    const readPage = async (configDir: string, remoteSessionId: string) => {
      const { executeExternalSessionTranscriptPageAction } = await import('@/session/actions/externalSessions/transcriptActions');
      return await executeExternalSessionTranscriptPageAction({
        machineId: 'machine-1', agentId: 'claude', remoteSessionId, direction: 'newer',
        source: { kind: 'claudeConfig', configDir, projectId: 'project-a' },
      });
    };
    const writeConversation = (projects: string, remoteSessionId: string, text: string) => {
      mkdirSync(join(projects, 'project-a'), { recursive: true });
      writeFileSync(join(projects, 'project-a', `${remoteSessionId}.jsonl`), `${JSON.stringify({
        type: 'user', uuid: `${remoteSessionId}-1`, sessionId: remoteSessionId, timestamp: '2026-12-01T10:00:00.000Z',
        message: { role: 'user', content: text },
      })}\n`);
    };
    const link = (target: string, path: string) => symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');

    it.each([
      { kind: 'account', selection: ['released-account'], sharedProjects: false },
      { kind: 'pool', selection: ['__groups', 'released-pool'], sharedProjects: true },
    ])('reads the conversation of a connected $kind', async ({ kind, selection, sharedProjects }) => {
      const configDir = join(homes(), ...selection, 'claude', 'claude-config');
      mkdirSync(configDir, { recursive: true });
      const projects = sharedProjects ? mkdtempSync(join(tmpdir(), 'happier-shared-projects-')) : join(configDir, 'projects');
      writeConversation(projects, `released-${kind}`, `asked on the ${kind}`);
      if (sharedProjects) link(projects, join(configDir, 'projects'));

      const page = await readPage(configDir, `released-${kind}`);

      expect(page).toMatchObject({ ok: true, hasMore: false });
      expect(JSON.stringify(page)).toContain(`asked on the ${kind}`);
      // A conversation that is no longer there is not read from anywhere else.
      const missing = await readPage(configDir, 'removed-conversation');
      expect(JSON.stringify(missing)).not.toContain('asked on the');
    });

    it('refuses folders that are not a connected home of this computer and Agent', async () => {
      const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'happier-not-connected-')));
      const own = join(homes(), 'own-account', 'claude', 'claude-config');
      const lookalike = join(elsewhere, 'connected-services', 'homes', 'claude-subscription', 'own-account', 'claude', 'claude-config');
      const otherAgent = join(homes(), 'own-account', 'codex', 'claude-config');
      const redirected = join(homes(), 'redirected-account', 'claude', 'claude-config');
      for (const directory of [own, lookalike, otherAgent, join(own, 'projects'), dirname(redirected)]) mkdirSync(directory, { recursive: true });
      link(elsewhere, redirected);

      for (const configDir of [elsewhere, lookalike, otherAgent, redirected, homes(), dirname(own), join(own, 'projects'), join(own, '..', '..', '..', '..')]) {
        await expect(validateExternalMachineSource({
          agentId: 'claude', source: { kind: 'claudeConfig', configDir }, env: process.env,
        }), configDir).rejects.toMatchObject({ code: 'source_invalid', operation: 'resolveSource' });
      }
      await expect(validateExternalMachineSource({
        agentId: 'claude', source: { kind: 'claudeConfig', configDir: own }, env: process.env,
      })).resolves.toMatchObject({ ok: true });
    });
  });

  /**
   * A selector inside the configured root stays caller-chosen: the admission
   * rule governs only the fields the host's own materialization determines.
   */
  it('admits a Claude source that names a project inside the configured config dir', async () => {
    const configDir = realpathSync(mkdtempSync(join(tmpdir(), 'happier-claude-config-')));
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);
    await expect(
      validateExternalMachineSource({
        agentId: 'claude',
        source: {
          kind: 'claudeConfig',
          projectId: 'project-a',
        },
        env: process.env,
      }),
    ).resolves.toMatchObject({
      ok: true,
      source: { kind: 'claudeConfig', configDir, projectId: 'project-a' },
    });
  });

  /**
   * Oh My Pi declares an `agentSettingOverride` agent directory, so the root a
   * user configured in account settings is the authorized one and this
   * machine's ambient root is not. Pinning admission to the environment would
   * delete that setting; admitting anything would let a request name any
   * directory. Both directions are the same rule.
   */
  it('admits the ohMyPi agent dir an account setting configured, and not the ambient one', async () => {
    const configuredAgentDir = realpathSync(mkdtempSync(join(tmpdir(), 'happier-omp-configured-')));
    const ambientAgentDir = realpathSync(mkdtempSync(join(tmpdir(), 'happier-omp-ambient-')));
    publishAgentSettings({ ohMyPiAgentDir: configuredAgentDir });
    const env = { PI_CODING_AGENT_DIR: ambientAgentDir } as NodeJS.ProcessEnv;

    await expect(
      validateExternalMachineSource({
        agentId: 'ohMyPi',
        source: { kind: 'ohMyPiAgentDir', agentDir: configuredAgentDir },
        env,
      }),
    ).resolves.toMatchObject({
      ok: true,
      source: { kind: 'ohMyPiAgentDir', agentDir: configuredAgentDir },
    });

    await expect(
      validateExternalMachineSource({
        agentId: 'ohMyPi',
        source: { kind: 'ohMyPiAgentDir', agentDir: ambientAgentDir },
        env,
      }),
    ).rejects.toMatchObject({
      name: 'ExternalSessionProviderFailureError',
      code: 'source_invalid',
      operation: 'resolveSource',
      retryable: false,
    });
  });

  /**
   * OpenCode's `agentSettingOverride` carries the whole authorization: a user
   * who already runs a server configures it and Happier reuses that one,
   * otherwise Happier owns the managed server outright. With no server
   * configured no override instance materializes, so a request that names a
   * base URL of its own names a source neither the machine's environment nor
   * the account's settings ever produced. Admitting it points the daemon's own
   * HTTP client at any address the daemon can reach.
   */
  it('refuses an OpenCode baseUrl when no server is configured, without dialing it', async () => {
    const server = await listenOnLoopback();
    try {
      await expect(
        validateExternalMachineSource({
          agentId: 'opencode',
          source: { kind: 'opencodeServer', baseUrl: server.baseUrl },
          env: {} as NodeJS.ProcessEnv,
        }),
      ).rejects.toMatchObject({
        name: 'ExternalSessionProviderFailureError',
        code: 'source_invalid',
        operation: 'resolveSource',
        retryable: false,
      });
      // Refusing after the address has already been dialed is not refusing it:
      // the request's only observable effect on the named host must be none.
      expect(server.received).toEqual([]);
    } finally {
      await server.close();
    }
  });

  /**
   * Omitting the field stays the supported managed flow, and a selector inside
   * the managed server stays caller-chosen: the rule governs only the fields
   * the host's own materialization determines.
   */
  it('admits the managed OpenCode default and a directory selector inside it', async () => {
    await expect(
      validateExternalMachineSource({
        agentId: 'opencode',
        source: { kind: 'opencodeServer' },
        env: {} as NodeJS.ProcessEnv,
      }),
    ).resolves.toMatchObject({
      ok: true,
      source: { kind: 'opencodeServer', managedEndpoint: true },
    });

    await expect(
      validateExternalMachineSource({
        agentId: 'opencode',
        source: { kind: 'opencodeServer', directory: '/tmp/opencode-project' },
        env: {} as NodeJS.ProcessEnv,
      }),
    ).resolves.toMatchObject({
      ok: true,
      source: { kind: 'opencodeServer', managedEndpoint: true, directory: '/tmp/opencode-project' },
    });
  });

  /**
   * The other direction of the same rule: with a server configured the
   * operator's own address is authorized, and it is the only one.
   */
  it('admits the OpenCode server an account setting configured, and not another one', async () => {
    const configured = await listenOnLoopback();
    const other = await listenOnLoopback();
    try {
      publishAgentSettings({ opencodeServerBaseUrl: configured.baseUrl });

      await expect(
        validateExternalMachineSource({
          agentId: 'opencode',
          source: { kind: 'opencodeServer', baseUrl: configured.baseUrl },
          env: {} as NodeJS.ProcessEnv,
        }),
      ).resolves.toMatchObject({
        ok: true,
        source: { kind: 'opencodeServer', baseUrl: configured.baseUrl },
      });

      await expect(
        validateExternalMachineSource({
          agentId: 'opencode',
          source: { kind: 'opencodeServer', baseUrl: other.baseUrl },
          env: {} as NodeJS.ProcessEnv,
        }),
      ).rejects.toMatchObject({
        name: 'ExternalSessionProviderFailureError',
        code: 'source_invalid',
        operation: 'resolveSource',
        retryable: false,
      });
    } finally {
      await configured.close();
      await other.close();
    }
  });

  it('refuses native deletion for an admitted OpenCode server without sending a DELETE', async () => {
    const configured = await listenOnLoopback();
    try {
      publishAgentSettings({ opencodeServerBaseUrl: configured.baseUrl });
      const { executeExternalSessionCandidateDeleteAction } = await import('@/session/actions/externalSessions/discoveryLinkActions');

      await expect(executeExternalSessionCandidateDeleteAction({
        machineId: 'machine-1',
        agentId: 'opencode',
        source: { kind: 'opencodeServer', baseUrl: configured.baseUrl },
        remoteSessionId: 'session-1',
      })).resolves.toMatchObject({ ok: false, errorCode: 'agent_unavailable', error: 'candidate_delete_not_supported' });
      expect(configured.received.some(request => request.startsWith('DELETE '))).toBe(false);
    } finally { await configured.close(); }
  });

  it('admits the scoped OpenCode endpoint saved for this Home and refuses a different endpoint', async () => {
    const configured = await listenOnLoopback();
    const other = await listenOnLoopback();
    try {
      publishAgentSettings({});
      scopedOpenCodeEndpoints = { [configuration.activeServerId]: configured.baseUrl };
      const settings = runtime.registry.createPluginSettingsService?.({
        pluginId: 'happier.agent.opencode', scope: { kind: 'account' },
      });
      expect((await settings?.snapshot())?.values.opencodeServerBaseUrlByServerIdV1)
        .toEqual({ [configuration.activeServerId]: configured.baseUrl });
      await expect(validateExternalMachineSource({
        agentId: 'opencode', source: { kind: 'opencodeServer', baseUrl: configured.baseUrl }, env: {},
      })).resolves.toMatchObject({
        ok: true, source: { kind: 'opencodeServer', baseUrl: configured.baseUrl },
      });
      await expect(validateExternalMachineSource({
        agentId: 'opencode', source: { kind: 'opencodeServer', baseUrl: other.baseUrl }, env: {},
      })).rejects.toMatchObject({ code: 'source_invalid', operation: 'resolveSource' });
    } finally {
      await configured.close();
      await other.close();
    }
  });

  it.each(['public_only', 'conflicting_alias', 'blank_public', 'invalid_public'] as const)(
    'selects the OpenCode endpoint using the public Home identity (%s)',
    async (scope) => {
      const configured = await listenOnLoopback();
      const legacy = await listenOnLoopback();
      const publicHomeId = `srv_external_admission_${scope}`;
      const homeUrl = `https://${scope.replaceAll('_', '-')}.external-admission.test`;
      try {
        const profile = await addServerProfile({ name: `External admission ${scope}`, serverUrl: homeUrl, webappUrl: homeUrl });
        await adoptServerProfileHomeConnectionDescriptor({
          expectedProfileId: profile.id,
          observation: 'exact',
          descriptor: { v: 1, revision: 1, homeServerIdentityId: publicHomeId, canonicalServerUrl: homeUrl,
            endpoints: [{ kind: 'https', url: homeUrl }] },
        });
        vi.stubEnv('HAPPIER_SERVER_URL', homeUrl);
        vi.stubEnv('HAPPIER_ACTIVE_SERVER_ID', profile.id);
        reloadConfiguration();
        expect(configuration.activeServerId).toBe(profile.id);
        expect(profile.id).not.toBe(publicHomeId);
        expect(await resolveServerProfileHomeIdentityId(profile.id)).toBe(publicHomeId);

        publishAgentSettings({});
        const publicValue = scope === 'blank_public' ? ''
          : scope === 'invalid_public' ? 'not a URL'
            : configured.baseUrl;
        scopedOpenCodeEndpoints = {
          [publicHomeId]: publicValue,
          ...(scope === 'public_only' ? {} : { [profile.id]: legacy.baseUrl }),
        };
        const settings = runtime.registry.createPluginSettingsService?.({
          pluginId: 'happier.agent.opencode', scope: { kind: 'account' },
        });
        expect((await settings?.snapshot())?.values.opencodeServerBaseUrlByServerIdV1)
          .toEqual(scopedOpenCodeEndpoints);
        if (scope === 'blank_public' || scope === 'invalid_public') {
          await expect(validateExternalMachineSource({
            agentId: 'opencode', source: { kind: 'opencodeServer', baseUrl: legacy.baseUrl }, env: {},
          })).rejects.toMatchObject({ code: 'source_invalid', operation: 'resolveSource' });
          expect(legacy.received).toEqual([]);
        } else {
          await expect(validateExternalMachineSource({
            agentId: 'opencode', source: { kind: 'opencodeServer', baseUrl: configured.baseUrl }, env: {},
          })).resolves.toMatchObject({
            ok: true, source: { kind: 'opencodeServer', baseUrl: configured.baseUrl },
          });
          expect(legacy.received).toEqual([]);
          if (scope === 'public_only') {
            const agent = runtime.registry.contributes.agentDefinitionsById.get('opencode');
            if (!agent) throw new Error('Expected the admitted OpenCode definition');
            const configuredSettings = await readConfiguredExternalSessionSettings({
              agents: [agent], registry: runtime.registry,
            });
            // Follow and the composed inventory use this same captured source
            // producer before the Agent's independent Follow capability check.
            const candidates = materializeConfiguredExternalSessionSourceCandidates({
              agents: [agent],
              account: { connectedServicesV2: [] },
              configuredSettings,
              activeServerId: profile.id,
            });
            expect(candidates.map(({ source }) => source)).toEqual([
              { kind: 'opencodeServer', baseUrl: `${configured.baseUrl}/` },
            ]);
          }
        }
      } finally {
        vi.unstubAllEnvs();
        reloadConfiguration();
        await configured.close();
        await legacy.close();
      }
    },
  );

  /**
   * Why the comparison against an authorized instance cannot move ahead of the
   * Agent leaf: it is only meaningful on canonicalized values. A trailing slash
   * is the same server, and the operator's own reuse flow sends whichever
   * spelling their client carries.
   */
  it('admits an equivalent spelling of the OpenCode server an account setting configured', async () => {
    const configured = await listenOnLoopback();
    try {
      publishAgentSettings({ opencodeServerBaseUrl: configured.baseUrl });

      await expect(
        validateExternalMachineSource({
          agentId: 'opencode',
          source: { kind: 'opencodeServer', baseUrl: `${configured.baseUrl}/` },
          env: {} as NodeJS.ProcessEnv,
        }),
      ).resolves.toMatchObject({
        ok: true,
        source: { kind: 'opencodeServer', baseUrl: configured.baseUrl },
      });
    } finally {
      await configured.close();
    }
  });
});
