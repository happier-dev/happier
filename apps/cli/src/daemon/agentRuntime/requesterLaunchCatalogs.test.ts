import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createForegroundAgentRuntimeBootstrapAuthorization, createRunnerAgentSessionBootstrapAuthorization } from './sessionBridgeAuthorization';
import { AgentRuntimeRunnerBootstrapV1Schema } from '@/agent/runtime/session/process/agentRuntimeRunnerProtocol';
import axios from 'axios';
import { accountSettingsParse } from '@happier-dev/protocol';
import { MCP_SERVER_CATALOG_ACCOUNT_KEY_V1, MCP_SERVER_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { buildPromptLibraryPhysicalKeyV1, PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createDeferred } from '@/testkit/async/deferred';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createCliMcpServerStoreForOperation } from '@/settings/mcp/mcpServerStore';
import { createCliPromptLibraryStore } from '@/settings/prompts/promptLibraryStore';
import { createRequesterLaunchCatalogDemand } from './requesterLaunchCatalogs';
import { readSessionCapabilitySelectionFromMetadataV1 } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';


const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe('Requester catalog launch bootstrap', () => {
  it('carries only current requester catalog references through both launch writers', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-requester-catalog-bootstrap-'));
    roots.push(happyHomeDir);
    const descriptor = {
      v: 1 as const, pluginId: 'happier.agent.grok', pluginVersion: '1.2.3', agentId: 'grok', backendId: 'grok',
      occurrenceId: 'occurrence-7',
      sourceCustody: { kind: 'managed' as const, immutableGenerationId: 'generation-7', installSource: 'npm' as const },
    };
    const scope = { accountId: 'alice', homeServerIdentityId: 'home-a', machineId: 'machine-a' };
    const selection = { skills: { v: 1 as const, forceIncludeSkillIds: ['selected-skill'],
      forceExcludeSkillIds: [], excludeNativeSkillNames: [] } };
    let revisions: { mcp?: number; skillRules?: number } = { mcp: 2, skillRules: 3 };
    const attribution = { accountId: scope.accountId, machineId: scope.machineId, serverId: 'server-a',
      installationId: 'installation-a' };
    const requesterCatalogs = createRequesterLaunchCatalogDemand({
      attribution, homeServerIdentityId: scope.homeServerIdentityId, readLaunchCatalogRevisions: () => revisions,
    }, scope.machineId, undefined, selection)!;
    const startupSelection = readSessionCapabilitySelectionFromMetadataV1({ skillSelectionV1: selection.skills });
    const input = { happyHomeDir, descriptor, publicReleaseRing: 'stable' as const, requesterCatalogs };
    const readBirths = async (catalogs = requesterCatalogs) => {
      const [spawn, foreground] = await Promise.all([
        createRunnerAgentSessionBootstrapAuthorization({ ...input, requesterCatalogs: catalogs }),
        createForegroundAgentRuntimeBootstrapAuthorization({ ...input, requesterCatalogs: catalogs, capability: 'capability' }),
      ]);
      try {
        return await Promise.all([spawn, foreground].map(async issued =>
          JSON.parse(await readFile(issued.authorization.bootstrapFilePath, 'utf8')).requesterCatalogs));
      } finally {
        await Promise.all([spawn.cleanupBootstrapFile(), foreground.cleanupBootstrapFiles()]);
      }
    };
    const expected = { ...scope, selection: startupSelection, ...revisions };
    expect(await readBirths()).toEqual([expected, expected]);
    revisions = { skillRules: 4 };
    expect(await readBirths()).toEqual([{ ...scope, selection: startupSelection, skillRules: 4 }, { ...scope, selection: startupSelection, skillRules: 4 }]);
    for (const mismatch of [{ accountId: 'bob' }, { homeServerIdentityId: 'home-b' }, { machineId: 'machine-b' }]) {
      expect(await readBirths({ ...requesterCatalogs, ...mismatch })).toEqual([undefined, undefined]);
    }
  });

  it('carries only current requester catalog references after owner reads and withdraws on feed changes', async () => {
    const channel = await createRequesterCurrentnessSocketHarness();
    const scope = { accountId: 'alice', homeServerIdentityId: 'home-a', machineId: 'machine-a' };
    const serverHttpBaseUrl = 'https://requester-launch-catalog.test';
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: scope.accountId })).toString('base64url')}.signature`, encryption: null };
    const observation = acquireRequesterAccountEncryptionCurrentness({ ...scope, token: credentials.token, serverBaseUrl: serverHttpBaseUrl });
    const foreignBearer = acquireRequesterAccountEncryptionCurrentness({ ...scope, token: 'foreign-bearer', serverBaseUrl: serverHttpBaseUrl });
    const settings = accountSettingsParse({});
    const fact = { mode: 'plain', version: 1, updatedAt: 1, signingKeyFingerprint: null, contentKeyFingerprint: null };
    let revision = 2;
    let cursor = 0;
    let ruleRevision = 3;
    let rulesDeleted = false;
    let entityId: string = MCP_SERVER_CATALOG_ACCOUNT_KEY_V1;
    const heldPageStarted = createDeferred<number>();
    const releaseHeldPage = createDeferred();
    let holdNextPage = false;
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/v1/account/encryption/currentness') return { status: 200, data: fact };
      if (parsed.pathname === '/v2/changes') {
        const after = Number(parsed.searchParams.get('after') ?? 0);
        if (holdNextPage) {
          holdNextPage = false;
          heldPageStarted.resolve(after);
          await releaseHeldPage.promise;
        }
        const changes = cursor > after ? [{ cursor, kind: 'account', entityId, changedAt: 1 }] : [];
        return { status: 200, data: { changes, nextCursor: cursor } };
      }
      if (parsed.pathname === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) {
        return { status: 200, data: { status: 'present', revision, content: { t: 'plain',
          v: { v: 1, servers: [], bindings: [] } } } };
      }
      if (parsed.pathname === PROMPT_LIBRARY_ROWS_ROUTE_V1) {
        return { status: 200, data: { status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
          key, revision: key === 'skill-rules' ? ruleRevision : 3,
          content: key === 'skill-rules' && rulesDeleted ? null : { t: 'plain', v: key === 'skill-rules'
            ? { key, value: { v: 1, rules: [{ id: 'private-rule', skillId: 'library-skill', enabled: true,
              target: { t: 'allMachines' }, createdAt: 1, updatedAt: 1 }] } }
            : emptyPromptLibraryRecordV1(key) },
        })) } };
      }
      throw new Error(`Unexpected GET ${url}`);
    });
    try {
      await observation.read();
      const release = observation.subscribeSessionFollowRules(() => {});
      try {
        await vi.waitFor(() => expect(observation.captureLaunchCatalogRead('mcp')).toBeTypeOf('function'));
        expect(foreignBearer.captureLaunchCatalogRead('mcp')).toBeUndefined();
        await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
          const scopeKey = resolveAccountSettingsScopeKeyForToken(credentials.token);
          const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl,
            snapshot: { source: 'network', settings, settingsVersion: 1, loadedAtMs: 1, scopeKey, settingsSecretsReadKeys: [] },
            captureLaunchCatalogRead: observation.captureLaunchCatalogRead, isCurrent: async () => true });
          const readRevisions = operationContext.readLaunchCatalogRevisions!;
          expect(readRevisions()).toEqual({});
          const store = createCliMcpServerStoreForOperation({ operationContext });
          const promptStore = createCliPromptLibraryStore({ credentials, operationContext });
          await promptStore.readCatalog(undefined, 'folders');
          expect(readRevisions()).toEqual({});
          await Promise.all([store.readCatalogForOperation(), promptStore.readCatalog(undefined, 'skill-rules')]);
          expect(readRevisions()).toEqual({ mcp: 2, skillRules: 3 });
          const beforeBirth = get.mock.calls.length;
          const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-requester-owner-catalog-'));
          roots.push(happyHomeDir);
          const descriptor = { v: 1 as const, pluginId: 'happier.agent.grok', pluginVersion: '1.2.3', agentId: 'grok',
            backendId: 'grok', occurrenceId: 'occurrence-7',
            sourceCustody: { kind: 'managed' as const, immutableGenerationId: 'generation-7', installSource: 'npm' as const } };
          const input = { happyHomeDir, publicReleaseRing: 'stable' as const, descriptor,
            requesterCatalogs: { ...scope, selection: {}, readCurrent: readRevisions } };
          const [spawn, foreground] = await Promise.all([
            createRunnerAgentSessionBootstrapAuthorization(input),
            createForegroundAgentRuntimeBootstrapAuthorization({ ...input, capability: 'capability' }),
          ]);
          try {
            for (const issued of [spawn, foreground]) {
              const bytes = await readFile(issued.authorization.bootstrapFilePath, 'utf8');
              expect(AgentRuntimeRunnerBootstrapV1Schema.parse(JSON.parse(bytes)).requesterCatalogs).toEqual({ ...scope,
                selection: {}, mcp: 2, skillRules: 3 });
              expect(bytes).not.toContain('private-rule');
              expect(bytes).not.toContain('library-skill');
            }
            expect(get.mock.calls).toHaveLength(beforeBirth);
          } finally {
            await Promise.all([spawn.cleanupBootstrapFile(), foreground.cleanupBootstrapFiles()]);
          }
          cursor++;
          revision++;
          await channel.hintAccountChange(cursor);
          expect(readRevisions().mcp).toBeUndefined();
          await vi.waitFor(() => expect(observation.captureLaunchCatalogRead('mcp')).toBeTypeOf('function'));
          await store.readCatalogForOperation();
          expect(readRevisions()).toEqual({ mcp: 3 });
          const skillRulesCursor = ++cursor;
          const skillRulesEntityId = buildPromptLibraryPhysicalKeyV1('skill-rules');
          entityId = skillRulesEntityId;
          ruleRevision++;
          rulesDeleted = true;
          // The admitted runner's wake reaches the feed before the daemon's socket copy.
          await observation.syncLaunchCatalogChanges(skillRulesCursor, new AbortController().signal);
          expect(readRevisions()).toEqual({ mcp: 3 });
          await promptStore.readPromptLibraryCatalog(undefined, { maintainSource: false, demandKey: 'skill-rules' });
          expect(readRevisions()).toEqual({ mcp: 3, skillRules: 4 });

          const socket = channel.clients.find(client => client.connected);
          const peer = socket?.id ? channel.server.sockets.sockets.get(socket.id) : undefined;
          if (!socket || !peer) throw new Error('Requester observation channel is unavailable');
          const deliverWake = async (seq: number, id: string) => {
            const received = createDeferred();
            socket.once('update', () => received.resolve());
            peer.emit('update', { id: `row-${seq}`, seq, createdAt: 2,
              body: { t: 'account-change', changeKinds: ['account'], entityIds: [id] } });
            await received.promise;
          };
          entityId = buildPromptLibraryPhysicalKeyV1('folders');
          holdNextPage = true;
          await deliverWake(++cursor, entityId);
          expect(await heldPageStarted.promise).toBe(skillRulesCursor);
          expect(readRevisions().skillRules).toBeUndefined();
          await deliverWake(skillRulesCursor, skillRulesEntityId);
          releaseHeldPage.resolve();
          await vi.waitFor(() => expect(observation.captureLaunchCatalogRead('skillRules')).toBeTypeOf('function'));
          expect(readRevisions(), 'the delayed, already classified wake must preserve the published Skill Rules revision')
            .toEqual({ mcp: 3, skillRules: 4 });
          await channel.disconnect();
          await vi.waitFor(() => expect(readRevisions()).toEqual({}));
        });
      } finally { release(); }
    } finally {
      releaseHeldPage.resolve();
      get.mockRestore();
      await foreignBearer.dispose();
      await observation.dispose();
      await channel.close();
    }
  });

});
