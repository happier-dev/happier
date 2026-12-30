import { appendFile, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { logger } from '@/ui/logger';

import {
  resolveExternalSessionsSourceKeyForDeclaration,
  ingestPluginManifestV2,
  ExternalSessionsSourceSchema,
  MAX_PLUGIN_TRANSCRIPT_SOURCES_PER_CONTRIBUTION,
  MAX_AGENT_ROUTING_ID_BYTES,
  PluginAgentContributionV2Schema,
  type PluginAgentContributionV2,
} from '@happier-dev/protocol';
import type { AgentExternalSessionsContribution } from '@happier-dev/plugin-sdk/sessions/external';
import { ExternalSessionsCandidatesListResponseSchema } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import { deriveLinkFromHostedMetadata } from '@happier-dev/agents';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { SessionMetadataTuplePatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { applyRuntimeDescriptorSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { QualifiedConnectedAccountPurposeBindingV1Schema } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import type { AgentRuntimeHandoffSurface, AgentSessionHostServices, AgentSessionRuntime, AgentSessionRuntimeContext, AgentTranscriptFileFollowHandle } from '@happier-dev/plugin-sdk/agents/runtime';
import { createPluginTranscriptFileFollowService } from '@/plugins/runtime/context/transcripts/fileFollow';
import { createTranscriptFileFollowPathGrantRegistry } from '@/plugins/runtime/context/transcripts/fileFollowGrants';
import { SessionRuntimeActivitySnapshotSchema } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';
import type { RuntimeActivitySnapshotTail } from '@/api/session/sessionClientPort';
import { createHostRuntimeActivityProjection } from '@/agent/runtime/session/activity/createHostRuntimeActivityProjection';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { createHostTerminalTranscriptFollowService } from '@/agent/runtime/session/terminal/transcriptFollow';
import { createSessionProviderInputConsumer } from '@/agent/runtime/session/input/sessionProviderInputConsumer';
import { registerSessionProviderInputAdmissionRpc, requestSessionInputLiveWork } from '@/agent/runtime/session/input/sessionProviderInputAdmissionRpc';
import type { RpcHandler } from '@/api/rpc/types';
import type { TrackedSession } from '@/daemon/types';
import { createSessionLiveWorkProducer } from '@/daemon/lifecycle/sessionLiveWorkProducer';
import { readSessionActivityEligibility } from '@/daemon/guard/sessionEligibility';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { createExternalSessionTerminalFollowProjector } from './terminalFollowProjection';
import { projectRuntimeTranscriptEvent } from '@/agent/runtime/session/transcripts/projectRuntimeTranscriptEvent';
import { mapPluginExternalTerminalSourceItem } from './pluginExternalSessionsAdapter';
import { PLUGIN_MANIFEST as CLAUDE_PLUGIN_MANIFEST } from '@happier-dev/plugins-claude/manifest';
import { PLUGIN_MANIFEST as AUGGIE_PLUGIN_MANIFEST } from '@happier-dev/plugins-auggie/manifest';
import { PLUGIN_MANIFEST as CODEX_PLUGIN_MANIFEST } from '@happier-dev/plugins-codex/manifest';
import { PLUGIN_MANIFEST as OPENCODE_PLUGIN_MANIFEST } from '@happier-dev/plugins-opencode/manifest';
import { PLUGIN_MANIFEST as PI_PLUGIN_MANIFEST } from '@happier-dev/plugins-pi/manifest';
import { PLUGIN_MANIFEST as OHMYPI_PLUGIN_MANIFEST } from '@happier-dev/plugins-ohmypi/manifest';
import {
  ExternalSessionProviderFailureError,
  type ExternalSessionFollowProviderOps,
  type ExternalSessionProviderOps,
} from './providerOps';
import type { HostExternalTranscriptFollowEvent } from './privateContract';
import type { ContextualExternalSessionTakeoverAdapter } from './contextualTakeoverAdmission';
import {
  createBoundedAgentExternalSessionsContribution,
  type AgentExternalSessionsManagedEndpointReadHost,
} from './agentExternalSessionsInvocation';
import {
  createAgentExternalSessionsExecutionSurface,
} from '@/agent/runtime/registry/agentExternalSessionsExecutionSurface';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { getConnectedServiceStateSharingDescriptor, resolveConnectedServiceMaterializedHomeRoot } from '@/daemon/connectedServices/catalogHooks';
import { resolveConnectedServiceNativeHomeTarget } from '@/daemon/connectedServices/materialize/resolveConnectedServiceNativeHomeTarget';
import { applyConnectedServiceStateSharingDescriptor } from '@/daemon/connectedServices/stateSharing/applyConnectedServiceStateSharingDescriptor';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExternalSessionSourceSurface } from '@/session/actions/externalSessions/providerOpsResolution';
import { mapExternalSessionProviderFailureToExternalSessionsError } from '@/session/actions/externalSessions/responseErrors';
import { validateExternalMachineSource } from '@/api/session/external/security/validateExternalMachineSource';
import { loadLinkedExternalSessionFromRaw } from '@/api/session/external/takeover/loadLinkedExternalSession';
import { ensureExternalSessionLink } from '@/api/session/external/linking/ensureExternalSessionLink';
import axios from '@/api/client/credentialAxios';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createSessionNotificationContextFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createCliRuntimeSessionStateBridge } from '@/agent/runtime/state/bridge';
import { subscribeSessionRuntimePublicationToMetadata } from '@/agent/runtime/identity/metadata/subscription';
import { createExternalSessionSourceKeyOwnerFromAgentProjection } from '@/plugins/projection/registry/externalSessionSources';
import type { AgentCatalogEntry } from '@/agent/catalog/types';

import {
  createConfiguredPluginExternalSessionsAdapter as createConfiguredPluginExternalSessionsAdapterOwner,
  createLiveConfiguredPluginExternalSessionsAdapter as createLiveConfiguredPluginExternalSessionsAdapterOwner,
  materializeConfiguredExternalSessionSourceCandidates,
  resolveConfiguredExternalSessionFollowTarget as resolveConfiguredExternalSessionFollowTargetOwner,
  type ConfiguredExternalSessionSourceAccountProjection,
} from './configuredSourceMaterializer';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

const testAgentOccurrence = (agentId: string) => Object.freeze({
  occurrenceId: `${agentId}:test-occurrence`,
  isCurrent: () => true,
});

let testCatalogEntry: AgentCatalogEntry | null = null;
// The entry this file admitted, because other cases here replace the process's current runtime and retire it.
const resolveTestCatalogEntry = async (agentId: string) =>
  testCatalogEntry?.id === agentId ? testCatalogEntry : null;

function resolveConfiguredExternalSessionFollowTarget(
  params: Omit<Parameters<typeof resolveConfiguredExternalSessionFollowTargetOwner>[0], 'resolveCatalogEntry'>,
) {
  return resolveConfiguredExternalSessionFollowTargetOwner({ ...params, resolveCatalogEntry: resolveTestCatalogEntry });
}

function createConfiguredPluginExternalSessionsAdapter(
  params: Omit<
    Parameters<typeof createConfiguredPluginExternalSessionsAdapterOwner>[0],
    'resolveAgentOccurrence' | 'resolveAgentSourceCustody' | 'resolveCatalogEntry'
  > & Partial<Pick<
    Parameters<typeof createConfiguredPluginExternalSessionsAdapterOwner>[0],
    'resolveAgentOccurrence' | 'resolveAgentSourceCustody' | 'resolveCatalogEntry'
  >>,
) {
  return createConfiguredPluginExternalSessionsAdapterOwner({
    ...params,
    resolveCatalogEntry: params.resolveCatalogEntry ?? resolveTestCatalogEntry,
    resolveAgentOccurrence: params.resolveAgentOccurrence ?? testAgentOccurrence,
    resolveAgentSourceCustody: params.resolveAgentSourceCustody ?? ((agentId) => ({
      kind: 'development',
      registeredRootId: `${agentId}:test-source-root`,
    })),
  });
}

function createLiveConfiguredPluginExternalSessionsAdapter(
  params: Omit<
    Parameters<typeof createLiveConfiguredPluginExternalSessionsAdapterOwner>[0],
    'resolveAgentOccurrence' | 'resolveAgentSourceCustody' | 'resolveCatalogEntry'
  > & Partial<Pick<
    Parameters<typeof createLiveConfiguredPluginExternalSessionsAdapterOwner>[0],
    'resolveAgentOccurrence' | 'resolveAgentSourceCustody' | 'resolveCatalogEntry'
  >>,
) {
  return createLiveConfiguredPluginExternalSessionsAdapterOwner({
    ...params,
    resolveCatalogEntry: params.resolveCatalogEntry ?? resolveTestCatalogEntry,
    resolveAgentOccurrence: params.resolveAgentOccurrence ?? testAgentOccurrence,
    resolveAgentSourceCustody: params.resolveAgentSourceCustody ?? ((agentId) => ({
      kind: 'development',
      registeredRootId: `${agentId}:test-source-root`,
    })),
  });
}

const codexContribution = {
  id: 'codex',
  title: 'Codex',
  runtime: { kind: 'custom' },
  primary: 'sessions',
  capabilities: {
    sessions: { open: ['create'], delivery: ['newTurn'], cancel: true },
    surfaces: ['externalSessions'],
  },
  surfaces: {
    externalSession: {
      sources: [{
        sourceKind: 'codexHome',
        terminalFollow: { userRowClassification: 'explicitV1' },
        schema: {
          fields: [
            { name: 'kind', kind: 'literal', value: 'codexHome' },
            { name: 'home', kind: 'enum', values: ['user', 'connectedService'] },
            { name: 'homePath', kind: 'string', min: 1, optional: true },
            { name: 'connectedServiceId', kind: 'string', min: 1, optional: true },
            { name: 'connectedServiceProfileId', kind: 'string', min: 1, optional: true },
            { name: 'connectedServiceGroupId', kind: 'string', min: 1, optional: true },
          ],
          refinements: [
            {
              kind: 'requiresWhenEquals',
              field: 'connectedServiceId',
              when: { field: 'home', equals: 'connectedService' },
            },
            {
              kind: 'forbidsWhenEquals',
              fields: [
                'connectedServiceId',
                'connectedServiceProfileId',
                'connectedServiceGroupId',
              ],
              when: { field: 'home', equals: 'user' },
            },
          ],
        },
        key: {
          segments: [
            { kind: 'literal', value: 'codexHome' },
            { kind: 'homeMode', field: 'home' },
            {
              kind: 'conditionalField',
              field: 'connectedServiceId',
              when: { field: 'home', equals: 'connectedService' },
            },
            {
              kind: 'connectedServiceScope',
              groupField: 'connectedServiceGroupId',
              profileField: 'connectedServiceProfileId',
              when: { field: 'home', equals: 'connectedService' },
            },
            { kind: 'field', field: 'homePath' },
          ],
        },
        instances: [
          { kind: 'default', constants: { home: 'user' } },
          {
            kind: 'connectedServiceProfiles',
            serviceId: 'openai-codex',
            constants: { home: 'connectedService' },
            fields: { serviceId: 'connectedServiceId', profileId: 'connectedServiceProfileId' },
          },
        ],
      }],
    },
  },
} satisfies PluginAgentContributionV2;

function agent(contribution: PluginAgentContributionV2 = codexContribution, pluginId: string = 'happier.codex') {
  return {
    id: contribution.id,
    identity: { pluginId, localId: contribution.id },
    richDefinition: { provenance: 'first_party' as const, definition: PluginAgentContributionV2Schema.parse(contribution) },
  };
}

async function connectedCodexSource(activeServerDir: string, profileId: string) {
  const homePath = await resolveConnectedServiceMaterializedHomeRoot('codex', {
    activeServerDir,
    serviceId: 'openai-codex',
    profileId,
  }, testCatalogEntry);
  if (!homePath) {
    throw new Error('Codex connected-service materialized home is unavailable in the test catalog');
  }
  const source = {
    kind: 'codexHome' as const,
    home: 'connectedService' as const,
    connectedServiceId: 'openai-codex',
    connectedServiceProfileId: profileId,
    homePath,
  };
  return {
    source,
    sourceId: resolveExternalSessionsSourceKeyForDeclaration(
      codexContribution.surfaces.externalSession.sources[0],
      source,
    ),
  };
}

async function withTemporaryActiveServerDir<T>(
  run: (activeServerDir: string) => Promise<T>,
): Promise<T> {
  const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-configured-source-materializer-'));
  try {
    return await run(activeServerDir);
  } finally {
    await rm(activeServerDir, { recursive: true, force: true });
  }
}

async function listCandidateIndexFiles(activeServerDir: string): Promise<string[]> {
  const root = join(activeServerDir, 'external-sessions', 'candidate-indexes', 'v1');
  const files: string[] = [];
  const walk = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.name === 'row-state.json') files.push(path);
    }
  };
  await walk(root);
  return files;
}

async function expectCandidateIndexesRetired(activeServerDir: string): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if ((await listCandidateIndexFiles(activeServerDir)).length === 0) return;
    await delay(10);
  }
  expect(await listCandidateIndexFiles(activeServerDir)).toEqual([]);
}

function readManifestAgentContribution(manifest: unknown, agentId: string) {
  const ingested = ingestPluginManifestV2(manifest);
  if (!ingested.ok) throw new Error(`Plugin manifest for ${agentId} must be valid`);
  const contribution = ingested.manifest.contributes.agents.find(
    (candidate) => candidate.id === agentId,
  );
  if (!contribution) throw new Error(`Plugin manifest must declare Agent ${agentId}`);
  return contribution;
}

async function loadCodexExternalSessionsContribution(params: Readonly<{
  env: NodeJS.ProcessEnv;
}>): Promise<AgentExternalSessionsContribution> {
  const contributionPath =
    '../../../../../packages/plugins/codex/src/agent/surfaces/sessions/external/contribution.js';
  const module = await import(contributionPath);
  const createContribution = module.createCodexExternalSessionsContribution as (
    options: typeof params,
  ) => AgentExternalSessionsContribution;
  return createContribution(params);
}

function providerOpsFromRealContribution(
  contribution: AgentExternalSessionsContribution,
  identity = { pluginId: CODEX_PLUGIN_MANIFEST.id, agentId: 'codex' },
  managedEndpointRead?: AgentExternalSessionsManagedEndpointReadHost,
): ExternalSessionProviderOps {
  const retirement = new AbortController();
  const surface = createAgentExternalSessionsExecutionSurface(
    createBoundedAgentExternalSessionsContribution({
      contribution,
      identity: {
        pluginId: identity.pluginId,
        agentId: identity.agentId,
        occurrenceId: 'configured-source-materializer-test',
        contributionQualifiedId: `${identity.pluginId}/agents/${identity.agentId}`,
        sourceCustody: {
          kind: 'development',
          registeredRootId: 'configured-source-materializer-test',
        },
      },
      isCurrent: () => true,
      retirementSignal: retirement.signal,
      managedEndpointRead,
      createInvocationExec: async () => createUnavailablePluginServices().exec,
    }),
  );
  if (
    !surface.validateSource
    || !surface.listCandidates
    || !surface.resolveLinkIdentity
    || !surface.pageTranscript
    || !surface.readAfterTranscript
  ) {
    throw new Error('Expected the real External Sessions source/list/transcript surface');
  }
  return {
    validateSource: surface.validateSource,
    listCandidates: surface.listCandidates,
    resolveLinkIdentity: surface.resolveLinkIdentity,
    pageTranscript: surface.pageTranscript,
    readAfterTranscript: surface.readAfterTranscript,
    canonicalizeLinkedSession: surface.canonicalizeLinkedSession,
  };
}

const resolveExactLinkIdentity: NonNullable<ExternalSessionProviderOps['resolveLinkIdentity']> = async ({
  source,
  remoteSessionId,
}) => ({ source, remoteSessionId });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function isAbortedSignal(signal: AbortSignal | null): boolean {
  return signal?.aborted === true;
}

describe('configured external-session source materializer', () => {
  let admittedRuntime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
  beforeAll(async () => {
    admittedRuntime = await createAdmittedPluginRuntimeFixture({
      controller: pluginReloadController,
      runtimeOptions: { pluginIds: [CODEX_PLUGIN_MANIFEST.id] },
    });
    testCatalogEntry = await admittedRuntime.registry.acquireAgentCatalogEntry!('codex');
  });
  afterAll(async () => { await admittedRuntime?.dispose(); });

  it('admits the connected Codex home through the real raw source surface without explicit preactivation', async () => {
    if (!admittedRuntime) throw new Error('Admitted runtime fixture unavailable');
    const activeServerDir = join(admittedRuntime.happyHomeDir, 'active-server');
    const expectedSource = (await connectedCodexSource(activeServerDir, 'work')).source;
    expect(await resolveConnectedServiceMaterializedHomeRoot('codex', {
      activeServerDir, serviceId: 'openai-codex', profileId: 'work',
    }, testCatalogEntry)).toBe(expectedSource.homePath);
    const source = ExternalSessionsSourceSchema.parse({
      kind: 'codexHome', home: 'connectedService',
      connectedServiceId: 'openai-codex', connectedServiceProfileId: 'work',
    });
    const result = await resolveExternalSessionSourceSurface('codex', source, { activeServerDir });
    expect(result).toMatchObject({ ok: true });
    expect(result).toMatchObject({ source: expectedSource });
  });

  it('retires only the replaced Agent occurrence while retaining the other Agent provider cache', async () => {
    const pi = agent(readManifestAgentContribution(PI_PLUGIN_MANIFEST, 'pi'));
    const ohmypi = agent(readManifestAgentContribution(OHMYPI_PLUGIN_MANIFEST, 'ohmypi'));
    const occurrences = new Map([
      ['pi', 'pi:1'],
      ['ohmypi', 'ohmypi:1'],
    ]);
    const resolveProviderOps = vi.fn(async (agentId: string): Promise<ExternalSessionProviderOps> => ({
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({
        candidates: [{ remoteSessionId: `${agentId}-session`, updatedAtMs: 1 }],
        nextCursor: null,
      }),
      pageTranscript: async () => ({
        items: [],
        nextCursor: null,
        tailCursor: null,
        hasMore: false,
        truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    }));
    const basis = { accountSettingsRevision: 'account:occurrence-isolation' };
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [pi, ohmypi],
      account: { connectedServicesV2: [] },
      basis,
      readCurrentBasis: () => basis,
      isCurrent: () => true,
      resolveAgentOccurrence: (agentId) => {
        const occurrenceId = occurrences.get(agentId);
        return occurrenceId
          ? {
              occurrenceId,
              isCurrent: () => occurrences.get(agentId) === occurrenceId,
            }
          : null;
      },
      resolveProviderOps,
    });

    await expect(composition.authorService.list({ limit: 10 })).resolves.toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ ref: expect.objectContaining({ remoteSessionId: 'pi-session' }) }),
        expect.objectContaining({ ref: expect.objectContaining({ remoteSessionId: 'ohmypi-session' }) }),
      ]),
    });
    expect(resolveProviderOps).toHaveBeenCalledTimes(2);

    occurrences.set('pi', 'pi:2');

    await expect(composition.authorService.list({ agentId: 'ohmypi', limit: 10 }))
      .resolves.toMatchObject({
        items: [expect.objectContaining({
          ref: expect.objectContaining({ remoteSessionId: 'ohmypi-session' }),
        })],
      });
    await expect(composition.authorService.list({ agentId: 'pi', limit: 10 }))
      .rejects.toMatchObject({ code: 'plugin_external_source_unavailable' });
    expect(resolveProviderOps).toHaveBeenCalledTimes(2);
    composition.dispose();
  });

  it('materializes independent Pi-family roots and changes only the configured Agent', () => {
    const pi = agent(readManifestAgentContribution(PI_PLUGIN_MANIFEST, 'pi'));
    const ohmypi = agent(readManifestAgentContribution(OHMYPI_PLUGIN_MANIFEST, 'ohmypi'));
    const materialize = (settings: Readonly<Record<string, Readonly<Record<string, unknown>>>>) =>
      materializeConfiguredExternalSessionSourceCandidates({
        agents: [pi, ohmypi],
        account: { connectedServicesV2: [] },
        configuredSettings: new Map(Object.entries(settings)),
      });

    expect(materialize({})).toEqual([
      { agentId: 'pi', source: { kind: 'piAgentDir' } },
      { agentId: 'ohmypi', source: { kind: 'ohMyPiAgentDir' } },
    ]);
    expect(materialize({
      pi: { piAgentDir: '/isolated/pi' },
      ohmypi: { ohMyPiAgentDir: '/isolated/omp' },
    })).toEqual([
      { agentId: 'pi', accountScopeKey: null, source: { kind: 'piAgentDir', agentDir: '/isolated/pi' } },
      { agentId: 'ohmypi', accountScopeKey: null, source: { kind: 'ohMyPiAgentDir', agentDir: '/isolated/omp' } },
    ]);
    expect(materialize({ pi: { piAgentDir: '/changed/pi' } })).toEqual([
      { agentId: 'pi', accountScopeKey: null, source: { kind: 'piAgentDir', agentDir: '/changed/pi' } },
      { agentId: 'ohmypi', source: { kind: 'ohMyPiAgentDir' } },
    ]);
  });

  it('materializes declared defaults and connected profiles using identifiers only', () => {
    const candidates = materializeConfiguredExternalSessionSourceCandidates({
      agents: [agent()],
      account: {
        connectedServicesV2: [{
          serviceId: 'openai-codex',
          profiles: [
            {
              profileId: 'work', status: 'connected', kind: 'oauth', providerEmail: 'private@example.com',
              providerAccountId: 'acct-secret', expiresAt: null, lastUsedAt: null, health: null,
            },
            {
              profileId: 'reauth', status: 'needs_reauth', kind: 'oauth', providerEmail: null,
              providerAccountId: null, expiresAt: null, lastUsedAt: null, health: null,
            },
          ],
          groups: [],
        }],
      },
    });

    expect(candidates).toEqual([
      { agentId: 'codex', source: { kind: 'codexHome', home: 'user' } },
      {
        agentId: 'codex',
        accountScopeKey: null,
        source: {
          kind: 'codexHome', home: 'connectedService',
          connectedServiceId: 'openai-codex', connectedServiceProfileId: 'work',
        },
      },
    ]);
    expect(JSON.stringify(candidates)).not.toMatch(/private@example|acct-secret|oauth/);
  });

  it('admits a connected Codex profile through the host-materialized home before the real leaf browses it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-codex-connected-source-admission-'));
    try {
      const activeServerDir = join(root, 'active-server');
      const connectedSource = await connectedCodexSource(activeServerDir, 'work');
      const connectedCodexHome = connectedSource.source.homePath;
      expect(ExternalSessionsSourceSchema.parse(connectedSource.source)).toEqual(connectedSource.source);
      const descriptor = await getConnectedServiceStateSharingDescriptor('codex');
      if (!descriptor?.nativeHome) throw new Error('Admitted Codex native home unavailable');
      const binding = QualifiedConnectedAccountPurposeBindingV1Schema.parse({
        purpose: { consumer: { pluginId: CODEX_PLUGIN_MANIFEST.id, localId: 'codex' }, purpose: 'model_upstream' },
        target: { kind: 'account', account: {
          service: { pluginId: CODEX_PLUGIN_MANIFEST.id, localId: 'openai-codex' }, accountId: 'work',
        } },
      });
      const purpose = binding.purpose;
      // The launch producer and source consumer must select the identical home.
      expect(connectedCodexHome).toBe(resolveConnectedServiceNativeHomeTarget({
        agentId: 'codex', activeServerDir, nativeHome: descriptor.nativeHome,
        snapshot: {
          purposes: [purpose], fileMaterializationPurposes: [{
            purpose, serviceRefs: [{ pluginId: CODEX_PLUGIN_MANIFEST.id, localId: 'openai-codex' }],
          }],
          bindings: [binding],
        },
      }));
      const remoteSessionId = '11111111-1111-1111-1111-111111111111';
      const sessionDirectory = join(connectedCodexHome, 'sessions', '2026', '08', '25');
      await mkdir(sessionDirectory, { recursive: true });
      await writeFile(
        join(sessionDirectory, `rollout-2026-08-25T12-00-00-${remoteSessionId}.jsonl`),
        `${JSON.stringify({
          type: 'session_meta',
          timestamp: '2026-08-25T12:00:00.000Z',
          payload: {
            id: remoteSessionId,
            timestamp: '2026-08-25T12:00:00.000Z',
            cwd: '/repo/connected-codex',
          },
        })}\n`,
        'utf8',
      );
      const contribution = await loadCodexExternalSessionsContribution({
        env: { ...process.env, CODEX_HOME: join(root, 'empty-user-codex-home') },
      });
      const ops = providerOpsFromRealContribution(contribution);
      await expect(ops.listCandidates({
        source: connectedSource.source,
        limit: 10,
        searchMode: 'fast',
      })).resolves.toMatchObject({
        candidates: [{
          remoteSessionId,
          linkData: { source: connectedSource.source },
        }],
      });
      const listCandidates = vi.fn(async (request: Parameters<typeof ops.listCandidates>[0]) =>
        await ops.listCandidates(request));
      const observedOps: ExternalSessionProviderOps = { ...ops, listCandidates };
      const basis = {
        accountSettingsRevision: 'account:connected-home',
      };
      const composition = await createConfiguredPluginExternalSessionsAdapter({
        agents: [agent(readManifestAgentContribution(CODEX_PLUGIN_MANIFEST, 'codex'))],
        account: {
          connectedServicesV2: [{
            serviceId: 'openai-codex',
            profiles: [{
              profileId: 'work',
              status: 'connected',
              kind: 'oauth',
              providerEmail: null,
              providerAccountId: null,
              expiresAt: null,
              lastUsedAt: null,
              health: null,
            }],
            groups: [],
          }],
        },
        basis,
        readCurrentBasis: () => basis,
        isCurrent: () => true,
        activeServerDir,
        resolveProviderOps: async () => observedOps,
      });

      try {
        let page = await composition.authorService.list({
          limit: 10,
          sourceId: connectedSource.sourceId,
        });
        expect(listCandidates).toHaveBeenCalledWith(expect.objectContaining({
          searchMode: 'fast',
          source: connectedSource.source,
        }));
        for (let continuation = 0; continuation < 3 && page.items.length === 0; continuation += 1) {
          expect(page.diagnostics).toBeUndefined();
          expect(page.nextCursor).toMatch(/^plugin_external_sessions_v1_/);
          page = await composition.authorService.list({ sourceId: connectedSource.sourceId, limit: 10, cursor: page.nextCursor! });
        }

        expect(page.items.map((item) => item.ref.remoteSessionId)).toContain(remoteSessionId);
        expect(composition.sourceRefusals).toEqual([]);
      } finally {
        composition.dispose();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('pages the final External Sessions rows within the byte budget without losing either source', async () => {
    const basis = { accountSettingsRevision: 'multi-source-list' };
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      basis,
      readCurrentBasis: () => basis,
      isCurrent: () => true,
      resolveProviderOps: async (agentId) => ({
        validateSource: ({ source }) => ({ ok: true, source }),
        listCandidates: async () => ({
          candidates: [{
            remoteSessionId: `${agentId}-session`,
            title: `${agentId} – ${'Weekly review '.repeat(12)}`,
            updatedAtMs: agentId === 'codex' ? 2 : 1,
          }],
          nextCursor: null,
        }),
        pageTranscript: async () => ({ items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false }),
        readAfterTranscript: async () => ({ outcome: 'already_current' }),
      } satisfies ExternalSessionProviderOps),
      agents: [agent(), agent(readManifestAgentContribution(PI_PLUGIN_MANIFEST, 'pi'))],
      account: { connectedServicesV2: [] },
    });
    try {
      const complete = await composition.authorService.list({ limit: 2 });
      expect(complete.items.map(({ ref }) => ref.remoteSessionId)).toEqual(['codex-session', 'pi-session']);
      expect(complete.nextCursor).toBeNull();

      const maxBytes = Buffer.byteLength(JSON.stringify(complete)) - 1;
      const first = await composition.authorService.list({ limit: 2, maxBytes });
      expect(first.items).toEqual(complete.items.slice(0, 1));
      expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThanOrEqual(maxBytes);
      if (!first.nextCursor) throw new Error('Expected a continuation for the second source');

      const second = await composition.authorService.list({ limit: 2, maxBytes, cursor: first.nextCursor });
      expect(second.items).toEqual(complete.items.slice(1));
      expect(Buffer.byteLength(JSON.stringify(second))).toBeLessThanOrEqual(maxBytes);
      expect(second.nextCursor).toBeNull();
    } finally {
      composition.dispose();
    }
  });

  it('refuses a malformed Account profile while keeping both Agents available', async () => {
    const basis = { accountSettingsRevision: 'malformed-profile' };
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      basis,
      readCurrentBasis: () => basis,
      isCurrent: () => true,
      resolveProviderOps: async (agentId) => ({
        validateSource: ({ source }) => ({ ok: true, source }),
        listCandidates: async () => ({ candidates: [{ remoteSessionId: `${agentId}-session`, updatedAtMs: 1 }], nextCursor: null }),
        pageTranscript: async () => ({ items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false }),
        readAfterTranscript: async () => ({ outcome: 'already_current' }),
      } satisfies ExternalSessionProviderOps),
      agents: [agent(), agent(readManifestAgentContribution(PI_PLUGIN_MANIFEST, 'pi'))],
      account: {
        connectedServicesV2: [{
          serviceId: 'openai-codex',
          profiles: [{
            profileId: '../secret', status: 'connected', kind: null, providerEmail: null,
            providerAccountId: null, expiresAt: null, lastUsedAt: null, health: null,
          }],
          groups: [],
        }],
      },
    });
    try {
      expect((await composition.authorService.list()).items.map((item) => item.ref.agentId).sort())
        .toEqual(['codex', 'pi']);
      expect(composition.sourceRefusals).toEqual([{
        agentId: 'codex', code: 'malformed_profile_id', message: expect.stringMatching(/profile identifier/i),
      }]);
    } finally {
      composition.dispose();
    }
  });

  it('fails closed before connected-profile expansion exceeds the canonical source ceiling', () => {
    const profiles = Array.from(
      { length: MAX_PLUGIN_TRANSCRIPT_SOURCES_PER_CONTRIBUTION + 1 },
      (_, index) => ({
        profileId: `profile-${index}`, status: 'connected' as const, kind: 'oauth' as const,
        providerEmail: null, providerAccountId: null, expiresAt: null, lastUsedAt: null, health: null,
      }),
    );
    expect(() => materializeConfiguredExternalSessionSourceCandidates({
      agents: [agent()],
      account: {
        connectedServicesV2: [{ serviceId: 'openai-codex', profiles, groups: [] }],
      },
    })).toThrow(/source capacity/i);
  });

  it('fails closed when static instances across Agent contributions exceed the canonical source ceiling', () => {
    const agents = Array.from(
      { length: MAX_PLUGIN_TRANSCRIPT_SOURCES_PER_CONTRIBUTION + 1 },
      (_, index) => ({ ...agent(), id: `codex-${index}` }),
    );

    expect(() => materializeConfiguredExternalSessionSourceCandidates({
      agents,
      account: { connectedServicesV2: [] },
    })).toThrow(/source capacity/i);
  });

  it('does not infer source instances when the Agent contribution omits declarations', () => {
    const withoutInstances: PluginAgentContributionV2 = {
      ...codexContribution,
      surfaces: {
        externalSession: {
          sources: codexContribution.surfaces.externalSession.sources.map(({ instances: _instances, ...source }) => source),
        },
      },
    };

    expect(materializeConfiguredExternalSessionSourceCandidates({
      agents: [agent(withoutInstances)],
      account: { connectedServicesV2: [] },
    })).toEqual([]);
  });

  it('resolves one configured provider-session follow target', async () => {
    const ops: ExternalSessionFollowProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      resolveLinkIdentity: async ({ source, remoteSessionId }) => ({
        source: {
          ...source,
          homePath: '/canonical/codex',
        },
        remoteSessionId,
        linkData: {},
      }),
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const basis = {
      accountSettingsRevision: 'account:1',
    };

    await expect(resolveConfiguredExternalSessionFollowTarget({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis,
      readCurrentBasis: () => basis,
      isCurrent: () => true,
      agentId: 'codex',
      remoteSessionId: 'remote-1',
      resolveProviderOps: async () => ops,
    })).resolves.toEqual({
      status: 'resolved',
      ref: {
        agentId: 'codex',
        sourceId: 'codexHome:user:::',
        remoteSessionId: 'remote-1',
      },
      source: {
        kind: 'codexHome',
        home: 'user',
        homePath: '/canonical/codex',
      },
    });
  });

  it('retains a materialization failure reason in one privacy-safe follow record', async () => {
    const basis = { accountSettingsRevision: 'captured' };
    let currentBasis = basis;
    const log = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    try {
      const result = await resolveConfiguredExternalSessionFollowTarget({
        agents: [agent()], account: { connectedServicesV2: [] }, basis,
        readCurrentBasis: () => currentBasis, isCurrent: () => true,
        agentId: 'codex', remoteSessionId: 'remote-1',
        resolveProviderOps: async () => {
          currentBasis = { accountSettingsRevision: 'private-account-revision' };
          return null;
        },
      });
      expect(result).toMatchObject({ status: 'unavailable',
        diagnostic: { reason: 'source_materialization_failed', sourceRegistryCode: 'account_settings_drift' } });
      const records = log.mock.calls.filter(([message]) => message === '[External Session] Follow target resolution failed');
      expect(records).toEqual([['[External Session] Follow target resolution failed', {
        code: 'plugin_external_follow_identity_unavailable', reason: 'source_materialization_failed',
        sourceRegistryCode: 'account_settings_drift',
      }]]);
      expect(JSON.stringify(records)).not.toContain('private-account-revision');
    } finally { log.mockRestore(); }
  });

  it('resolves retained Pi Session source inputs through the current pinned root and refuses a foreign retained file', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-pi-retained-source-')));
    const previousHome = process.env.HOME;
    const previousUserProfile = process.env.USERPROFILE;
    try {
      // The home/environment and vendor filesystem are the system boundaries;
      // configured admission, native identity lookup, and canonical keys are real.
      process.env.HOME = root;
      process.env.USERPROFILE = root;
      const agentDir = join(root, '.pi', 'agent');
      const rootA = join(root, 'history-a');
      const rootB = join(root, 'history-b');
      const sessionFile = join(rootA, '--project--', 'retained-session.jsonl');
      await mkdir(agentDir, { recursive: true });
      await mkdir(join(rootA, '--project--'), { recursive: true });
      await mkdir(join(rootB, '--project--'), { recursive: true });
      const header = `${JSON.stringify({ type: 'session', version: 3, id: 'retained-session',
        cwd: '/native/pi-project', timestamp: '2026-01-01T00:00:00.000Z' })}\n`;
      await writeFile(sessionFile, header);
      // A duplicate native id in a different root must not rescue the old binding.
      await writeFile(join(rootB, '--project--', 'retained-session.jsonl'), header);
      const contributionPath = '../../../../../packages/plugins/pi/src/agent/externalSessions/contribution.js';
      const { createPiExternalSessionsContribution } = await import(contributionPath);
      const contribution: AgentExternalSessionsContribution = createPiExternalSessionsContribution({ env: {} });
      const ops = providerOpsFromRealContribution(contribution, { pluginId: PI_PLUGIN_MANIFEST.id, agentId: 'pi' });
      const declaration = readManifestAgentContribution(PI_PLUGIN_MANIFEST, 'pi');
      const piAgent = { ...agent(declaration), identity: { pluginId: PI_PLUGIN_MANIFEST.id, localId: 'pi' } };
      const boundSource = { kind: 'piAgentDir', agentDir, sessionFile };
      const basis = { accountSettingsRevision: 'account:retained-pi' };
      const resolveAt = async (sessionsRoot: string) => {
        await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ sessionDir: sessionsRoot }));
        const composition = await createConfiguredPluginExternalSessionsAdapter({
          agents: [piAgent], account: { connectedServicesV2: [] }, basis,
          readCurrentBasis: () => basis, isCurrent: () => true, resolveProviderOps: async () => ops,
        });
        try {
          const retainedTakeoverInput = { agentId: 'pi', remoteSessionId: 'retained-session',
            source: boundSource };
          return {
            follow: await composition.compositionPort.resolveFollowTarget({ agentId: 'pi', remoteSessionId: 'retained-session', boundSource }),
            accounting: await composition.compositionPort.resolveSourceIdentity({ agentId: 'pi', remoteSessionId: 'retained-session', boundSource }),
            takeover: await composition.admitPersistedTakeoverSource(retainedTakeoverInput),
          };
        } finally { composition.dispose(); }
      };
      const expectedSource = { kind: 'piAgentDir', agentDir, sessionsRoot: rootA };
      const sourceDeclaration = declaration.surfaces?.externalSession.sources[0];
      if (!sourceDeclaration) throw new Error('Pi source declaration unavailable');
      const expectedRef = { agentId: 'pi', remoteSessionId: 'retained-session',
        sourceId: resolveExternalSessionsSourceKeyForDeclaration(sourceDeclaration, expectedSource) };
      expect(await resolveAt(rootA)).toMatchObject({
        // Pi does not declare terminal Follow; normalizing retained inputs must
        // not grant that separate capability to the accounting consumer.
        follow: { status: 'unavailable' },
        accounting: { status: 'resolved', ref: expectedRef, source: expectedSource },
        takeover: { source: { ...expectedSource, sessionFile } },
      });
      expect(await resolveAt(rootB)).toMatchObject({
        follow: { status: 'unavailable' }, accounting: { status: 'unavailable' }, takeover: null,
      });
    } finally {
      if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
      if (previousUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = previousUserProfile;
      await rm(root, { recursive: true, force: true });
    }
  });

  it('follows the Session\'s exact bound source instead of scanning the configured aggregate', async () => {
    // Two configured sources of the same Agent expose the same remote id: the
    // default user home and a Connected Account profile home. Scanning the
    // aggregate makes both resolve, which is indistinguishable from a genuinely
    // ambiguous identity even though this Session already holds an exact source
    // binding from its own link authority.
    const account: ConfiguredExternalSessionSourceAccountProjection = {
      connectedServicesV2: [{
        serviceId: 'openai-codex',
        profiles: [{
          profileId: 'work',
          status: 'connected',
          kind: 'oauth',
          providerEmail: 'private@example.com',
          providerAccountId: 'acct-secret',
          expiresAt: null,
          lastUsedAt: null,
          health: null,
        }],
        groups: [],
      }],
    };
    const basis = {
      accountSettingsRevision: 'account:1',
    };
    const resolveLinkIdentity = vi.fn<
      ExternalSessionFollowProviderOps['resolveLinkIdentity']
    >(async ({ source, remoteSessionId }) => ({
      source,
      remoteSessionId,
      linkData: {},
    }));
    const ops: ExternalSessionFollowProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      resolveLinkIdentity,
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    await withTemporaryActiveServerDir(async (activeServerDir) => {
      const workSource = await connectedCodexSource(activeServerDir, 'work');
      const retiredSource = await connectedCodexSource(activeServerDir, 'retired-profile');
      const request = {
        agents: [agent()],
        account,
        basis,
        readCurrentBasis: () => basis,
        isCurrent: () => true,
        activeServerDir,
        agentId: 'codex',
        remoteSessionId: 'remote-1',
        resolveProviderOps: async () => ops,
      } as const;

      await expect(resolveConfiguredExternalSessionFollowTarget(request))
        .resolves.toEqual({
          status: 'unavailable',
          code: 'plugin_external_follow_identity_ambiguous',
          diagnostic: { reason: 'identity_ambiguous' },
        });
      expect(resolveLinkIdentity).toHaveBeenCalledTimes(2);

      resolveLinkIdentity.mockClear();
      await expect(resolveConfiguredExternalSessionFollowTarget({
        ...request,
        // The Session carries the exact host-stamped home it was linked through.
        // The aggregate must not decide that another configured source is close
        // enough simply because it reports the same provider session id.
        boundSource: workSource.source,
      })).resolves.toEqual({
        status: 'resolved',
        ref: {
          agentId: 'codex',
          sourceId: workSource.sourceId,
          remoteSessionId: 'remote-1',
        },
        source: workSource.source,
      });
      // The other configured source is never consulted at all: the bound source
      // is an authority, not a preference among scan results.
      expect(resolveLinkIdentity).toHaveBeenCalledOnce();
      expect(resolveLinkIdentity).toHaveBeenCalledWith(
        expect.objectContaining({ source: workSource.source }),
      );

      // A bound source no longer present in the configured aggregate fails
      // closed. Following whichever remaining source answers for the same remote
      // id would hand this Session a transcript it was never linked to.
      resolveLinkIdentity.mockClear();
      await expect(resolveConfiguredExternalSessionFollowTarget({
        ...request,
        boundSource: retiredSource.source,
      })).resolves.toEqual({
        status: 'unavailable',
        code: 'plugin_external_follow_identity_unavailable',
        diagnostic: { reason: 'retained_source_not_matched' },
      });
      expect(resolveLinkIdentity).not.toHaveBeenCalled();
    });
  });

  it('bounds configured-source validation within the inherited terminal admission deadline', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const pendingValidation = deferred<{
      ok: true;
      source: { kind: 'codexHome'; home: 'user' };
    }>();
    let validationSignal: AbortSignal | null = null;
    const resolveLinkIdentity = vi.fn(resolveExactLinkIdentity);
    const basis = {
      accountSettingsRevision: 'account:1',
    };
    let outcome: Awaited<ReturnType<typeof resolveConfiguredExternalSessionFollowTarget>> | null = null;
    const resolution = resolveConfiguredExternalSessionFollowTarget({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis,
      readCurrentBasis: () => basis,
      isCurrent: () => true,
      agentId: 'codex',
      remoteSessionId: 'remote-1',
      admissionDeadlineAtMs: 10_001,
      resolveProviderOps: async () => ({
        validateSource: async ({ signal }) => {
          validationSignal = signal ?? null;
          return await pendingValidation.promise;
        },
        resolveLinkIdentity,
        pageTranscript: async () => ({
          items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
        }),
        readAfterTranscript: async () => ({ outcome: 'already_current' as const }),
      }),
    }).then((value) => {
      outcome = value;
      return value;
    });

    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(validationSignal).toBeInstanceOf(AbortSignal);

      await vi.advanceTimersByTimeAsync(1);

      expect(outcome).toEqual({
        status: 'unavailable',
        code: 'plugin_operation_deadline_exceeded',
      });
      expect(isAbortedSignal(validationSignal)).toBe(true);
      expect(resolveLinkIdentity).not.toHaveBeenCalled();
    } finally {
      pendingValidation.resolve({
        ok: true,
        source: { kind: 'codexHome', home: 'user' },
      });
      await vi.advanceTimersByTimeAsync(0);
      await resolution;
      vi.useRealTimers();
    }
  });

  it('bounds configured-provider acquisition within the inherited terminal admission deadline', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const pendingProviderOps = deferred<ExternalSessionFollowProviderOps>();
    const validateSource = vi.fn(async ({ source }: Parameters<
      ExternalSessionFollowProviderOps['validateSource']
    >[0]) => ({ ok: true as const, source }));
    const resolveLinkIdentity = vi.fn(resolveExactLinkIdentity);
    const basis = {
      accountSettingsRevision: 'account:1',
    };
    let outcome: Awaited<ReturnType<typeof resolveConfiguredExternalSessionFollowTarget>> | null = null;
    const resolution = resolveConfiguredExternalSessionFollowTarget({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis,
      readCurrentBasis: () => basis,
      isCurrent: () => true,
      agentId: 'codex',
      remoteSessionId: 'remote-1',
      admissionDeadlineAtMs: 10_001,
      resolveProviderOps: async () => await pendingProviderOps.promise,
    }).then((value) => {
      outcome = value;
      return value;
    });

    try {
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(1);

      expect(outcome).toEqual({
        status: 'unavailable',
        code: 'plugin_operation_deadline_exceeded',
      });
      expect(validateSource).not.toHaveBeenCalled();
      expect(resolveLinkIdentity).not.toHaveBeenCalled();
    } finally {
      pendingProviderOps.resolve({
        validateSource,
        resolveLinkIdentity,
        pageTranscript: async () => ({
          items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
        }),
        readAfterTranscript: async () => ({ outcome: 'already_current' as const }),
      });
      await vi.advanceTimersByTimeAsync(0);
      await resolution;
      vi.useRealTimers();
    }
  });

  it('keeps terminal follow unavailable when the Agent source omits explicit user-row classification', async () => {
    const sourceWithoutTerminalFollow = {
      ...codexContribution,
      surfaces: {
        externalSession: {
          sources: codexContribution.surfaces.externalSession.sources.map(
            ({ terminalFollow: _terminalFollow, ...source }) => source,
          ),
        },
      },
    } satisfies PluginAgentContributionV2;
    const target = await resolveConfiguredExternalSessionFollowTarget({
      agents: [agent(sourceWithoutTerminalFollow)],
      account: { connectedServicesV2: [] },
      basis: {
        accountSettingsRevision: 'account:1',
      },
      readCurrentBasis: () => ({
        accountSettingsRevision: 'account:1',
      }),
      isCurrent: () => true,
      agentId: 'codex',
      remoteSessionId: 'remote-1',
      resolveProviderOps: async () => ({
        validateSource: async ({ source }) => ({ ok: true, source }),
        listCandidates: async () => ({ candidates: [], nextCursor: null }),
        resolveLinkIdentity: async ({ source, remoteSessionId }) => ({
          source,
          remoteSessionId,
          linkData: {},
        }),
        pageTranscript: async () => ({
          items: [],
          nextCursor: null,
          tailCursor: null,
          hasMore: false,
          truncated: false,
        }),
        readAfterTranscript: async () => ({ outcome: 'already_current' }),
      }),
    });

    expect(target).toEqual({
      status: 'unavailable',
      code: 'plugin_external_follow_identity_unavailable',
      diagnostic: { reason: 'no_eligible_source', matchingSources: 1, currentSources: 1, followCapableSources: 0 },
    });
  });

  it('keeps a configured terminal source unavailable without a bound host follow port', async () => {
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: {
        accountSettingsRevision: 'account:1',
      },
      readCurrentBasis: () => ({
        accountSettingsRevision: 'account:1',
      }),
      isCurrent: () => true,
      resolveProviderOps: async () => ({
        validateSource: async ({ source }) => ({ ok: true as const, source }),
        listCandidates: async () => ({ candidates: [], nextCursor: null }),
        resolveLinkIdentity: resolveExactLinkIdentity,
        pageTranscript: async () => ({
          items: [],
          nextCursor: null,
          tailCursor: null,
          hasMore: false,
          truncated: false,
        }),
        readAfterTranscript: async () => ({ outcome: 'already_current' as const }),
      }),
    });

    await expect(composition.compositionPort.resolveFollowTarget({
      agentId: 'codex',
      remoteSessionId: 'remote-1',
    })).resolves.toEqual({
      status: 'unavailable',
      code: 'plugin_external_follow_identity_unavailable',
      diagnostic: { reason: 'no_eligible_source', matchingSources: 1, currentSources: 1, followCapableSources: 0 },
    });
  });

  it('keeps terminal follow unavailable when the current runtime lacks bounded replay', async () => {
    const incompleteRuntime: ExternalSessionFollowProviderOps & Pick<
      ExternalSessionProviderOps,
      'listCandidates'
    > = {
      validateSource: async ({ source }) => ({ ok: true as const, source }),
      listCandidates: async () => ({
        candidates: [{ remoteSessionId: 'remote-1', updatedAtMs: 1 }],
        nextCursor: null,
      }),
      resolveLinkIdentity: resolveExactLinkIdentity,
      pageTranscript: async () => ({
        items: [],
        nextCursor: null,
        tailCursor: null,
        hasMore: false,
        truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' as const }),
      // Deliberately malformed runtime-boundary fixture: pageTranscript is the
      // missing fact this fail-closed test exercises.
    };
    expect(Reflect.deleteProperty(incompleteRuntime, 'pageTranscript')).toBe(true);

    await expect(resolveConfiguredExternalSessionFollowTarget({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: {
        accountSettingsRevision: 'account:1',
      },
      readCurrentBasis: () => ({
        accountSettingsRevision: 'account:1',
      }),
      isCurrent: () => true,
      agentId: 'codex',
      remoteSessionId: 'remote-1',
      resolveProviderOps: async () => incompleteRuntime,
    })).resolves.toEqual({
      status: 'unavailable',
      code: 'plugin_external_follow_identity_unavailable',
      diagnostic: { reason: 'no_eligible_source', matchingSources: 1, currentSources: 1, followCapableSources: 0 },
    });

    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: {
        accountSettingsRevision: 'account:1',
      },
      readCurrentBasis: () => ({
        accountSettingsRevision: 'account:1',
      }),
      isCurrent: () => true,
      resolveProviderOps: async () => incompleteRuntime,
      followTranscript: vi.fn(async () => ({
        status: 'unavailable' as const,
        code: 'plugin_external_follow_unavailable',
      })),
    });
    expect((await composition.authorService.capabilities()).follow).toEqual({
      status: 'unavailable',
      code: 'plugin_external_follow_unavailable',
    });
    expect((await composition.authorService.list()).items[0]?.capabilities)
      .not.toContain('follow');
  });

  it.each([
    ['codex', CODEX_PLUGIN_MANIFEST],
    ['opencode', OPENCODE_PLUGIN_MANIFEST],
  ] as const)('keeps the shipped %s Agent terminal follow unavailable until its writer proves the strict classification contract', async (agentId, manifest) => {
    const contribution = readManifestAgentContribution(manifest, agentId);
    const resolveProviderOps = vi.fn(async (): Promise<ExternalSessionFollowProviderOps & Pick<
      ExternalSessionProviderOps,
      'listCandidates'
    >> => ({
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({ candidates: [], nextCursor: null }),
      resolveLinkIdentity: async ({ source, remoteSessionId }) => ({
        source,
        remoteSessionId,
        linkData: {},
      }),
      pageTranscript: async () => ({
        items: [],
        nextCursor: null,
        tailCursor: null,
        hasMore: false,
        truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    }));

    await expect(resolveConfiguredExternalSessionFollowTarget({
      agents: [{
        id: agentId,
        identity: { pluginId: manifest.id, localId: agentId },
        richDefinition: { provenance: 'first_party', definition: contribution },
      }],
      account: { connectedServicesV2: [] },
      basis: {
        accountSettingsRevision: 'account:1',
      },
      readCurrentBasis: () => ({
        accountSettingsRevision: 'account:1',
      }),
      isCurrent: () => true,
      agentId,
      remoteSessionId: 'remote-1',
      resolveProviderOps,
    })).resolves.toEqual({
      status: 'unavailable',
      code: 'plugin_external_follow_identity_unavailable',
      diagnostic: { reason: 'no_eligible_source', matchingSources: 1, currentSources: 1, followCapableSources: 0 },
    });
    expect(resolveProviderOps).toHaveBeenCalledOnce();
  });

  it.each([
    { timing: 'existing', resumability: true, longCwd: false, sharedState: false },
    { timing: 'created after SessionStart', resumability: true, longCwd: false, sharedState: false },
    { timing: 'created after SessionStart', resumability: false, longCwd: false, sharedState: false },
    { timing: 'existing', resumability: true, longCwd: true, sharedState: false },
    { timing: 'existing', resumability: true, longCwd: true, sharedState: true },
    { timing: 'created after SessionStart', resumability: true, longCwd: true, sharedState: true },
  ] as const)('admits the shipped claude Agent terminal follow and publishes known idle and active Activity ($timing transcript, resume=$resumability, long cwd=$longCwd, shared state=$sharedState)', async ({ timing, resumability, longCwd, sharedState }) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-claude-configured-follow-')));
    const nativeConfigDir = sharedState ? join(root, 'native', '.claude') : root;
    const configDir = sharedState
      ? join(root, 'daemon', 'connected-services', 'homes', 'claude-subscription', 'profile', 'claude', 'claude-config')
      : root;
    const nativeLongCwd = process.platform === 'win32'
      ? 'C:\\Users\\Alice\\' + 'machine-resources\\session-directory\\'.repeat(7) + 'workspace'
      : '/repo/' + 'machine-resources/session-directory/'.repeat(7) + 'workspace';
    const cwd = longCwd ? nativeLongCwd : root;
    // Native directory evaluated with installed Claude Code 2.1.296, independently of Happier's resolver.
    const nativeProjectId = longCwd
      ? process.platform === 'win32'
        ? 'C--Users-Alice-machine-resources-session-directory-machine-resources-session-directory-machine-resources-session-directory-machine-resources-session-directory-machine-resources-session-directory-machi-vuldd7'
        : '-repo-machine-resources-session-directory-machine-resources-session-directory-machine-resources-session-directory-machine-resources-session-directory-machine-resources-session-directory-machine-resour-kkf00o'
      : '-test';
    const projectDir = join(nativeConfigDir, 'projects', nativeProjectId);
    const remoteSessionId = '33333333-3333-3333-3333-333333333333';
    const transcriptPath = join(configDir, 'projects', nativeProjectId, `${remoteSessionId}.jsonl`);
    if (timing === 'existing') {
      await mkdir(projectDir, { recursive: true });
      await writeFile(join(projectDir, `${remoteSessionId}.jsonl`),
        JSON.stringify({ type: 'user', uuid: 'history', timestamp: new Date(0).toISOString(), message: { content: 'history' } }) + '\n');
    }
    if (sharedState) {
      await mkdir(join(nativeConfigDir, 'projects'), { recursive: true });
      const definitionPath = '../../../../../packages/plugins/claude/src/agent/definition.js';
      const { AGENT_STATE_SHARING_DESCRIPTOR: descriptor } = await import(definitionPath) as {
        AGENT_STATE_SHARING_DESCRIPTOR: NonNullable<Awaited<ReturnType<typeof getConnectedServiceStateSharingDescriptor>>>;
      };
      await applyConnectedServiceStateSharingDescriptor({
        descriptor,
        nativeSourceContext: { sourceRoot: nativeConfigDir, sourceEnv: { CLAUDE_CONFIG_DIR: nativeConfigDir } },
        target: { targetMaterializedRoot: configDir, targetMaterializedEnv: {} },
        configMode: 'isolated', requestedStateMode: 'shared', effectiveStateMode: 'shared', cwd,
      });
      expect(await realpath(join(configDir, 'projects'))).toBe(join(nativeConfigDir, 'projects'));
    }
    // The authenticated hook grants the not-yet-created path in production. Keep the
    // actual grant/follower owners: a fixture requiring realpath up front hides this race.
    const grants = createTranscriptFileFollowPathGrantRegistry();
    await grants.grant({ pluginId: CLAUDE_PLUGIN_MANIFEST.id, runtimeId: 'claude-follow-test',
      scope: { kind: 'session', sessionId: 'claude-activity' }, path: transcriptPath,
      reason: 'providerTranscriptSource', evidence: { kind: 'sessionStartTranscriptPath', providerSessionId: remoteSessionId } });
    const fileFollow = createPluginTranscriptFileFollowService({ pluginId: CLAUDE_PLUGIN_MANIFEST.id,
      runtimeId: 'claude-follow-test', readSessionId: () => 'claude-activity', fileFollowPathGrants: grants });
    const fileHandles: AgentTranscriptFileFollowHandle[] = [];
    const contributionPath = '../../../../../packages/plugins/claude/src/agent/surfaces/sessions/external/contribution.js';
    const { createClaudeExternalSessionsContribution } = await import(contributionPath);
    const contribution: AgentExternalSessionsContribution = createClaudeExternalSessionsContribution({ env: { CLAUDE_CONFIG_DIR: configDir } });
    const ops = providerOpsFromRealContribution(contribution, { pluginId: CLAUDE_PLUGIN_MANIFEST.id, agentId: 'claude' });
    if (!ops.resolveLinkIdentity) throw new Error('Claude follow identity operation unavailable');
    const followOps = { ...ops, resolveLinkIdentity: ops.resolveLinkIdentity };
    const handoffPath = '../../../../../packages/plugins/claude/src/agent/surfaces/sessions/handoff/providerOps.js';
    const { claudeHandoffSurface } = await import(handoffPath) as { claudeHandoffSurface: AgentRuntimeHandoffSurface };
    const localMetadata = longCwd ? await claudeHandoffSurface.buildRuntimeLocalMetadata?.({
      identity: { machineId: 'machine-1', workingDirectory: cwd, transcriptStorage: 'direct', vendorResumeId: remoteSessionId },
      runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: { configDir } },
    }, {
      plugin: { id: CLAUDE_PLUGIN_MANIFEST.id, version: CLAUDE_PLUGIN_MANIFEST.version },
      contribution: { id: 'claude', qualifiedId: `${CLAUDE_PLUGIN_MANIFEST.id}/agents/claude` },
      surface: 'agent', invokedAtMs: Date.now(), signal: new AbortController().signal,
      services: createUnavailablePluginServices(),
    }) : null;
    const producedSource = longCwd ? ExternalSessionsSourceSchema.parse(localMetadata?.externalSessionSource) : undefined;
    // Fresh create admission has no retained native id/source binding. The real
    // default-source resolver must discover the file in its linked config home.
    const boundSource = sharedState ? undefined : producedSource;
    const basis = { accountSettingsRevision: 'account:claude' };
    const resolveTarget = () => resolveConfiguredExternalSessionFollowTarget({
        agents: [{ id: 'claude', identity: { pluginId: CLAUDE_PLUGIN_MANIFEST.id, localId: 'claude' },
          richDefinition: { provenance: 'first_party', definition: readManifestAgentContribution(CLAUDE_PLUGIN_MANIFEST, 'claude') } }],
        account: { connectedServicesV2: [] }, basis, readCurrentBasis: () => basis, isCurrent: () => true,
        agentId: 'claude', remoteSessionId, boundSource, resolveProviderOps: async () => followOps,
    });
    // Runtime imports keep plugin compilation ownership, matching the existing Claude projector harness.
    const fixturesPath = '../../../../../packages/plugins/claude/src/agent/runtime/engine.testkit.js';
    const sdkPath = '../../../../../packages/plugins/claude/src/agent/runtime/remote/sdk/session.js';
    const nativePath = '../../../../../packages/plugins/claude/src/agent/runtime/nativeRuntime.js';
    const fixtures = await import(fixturesPath) as {
      createTerminalHostFixture(): { service: unknown };
      createEventsFixture(): { service: unknown };
      createSdkExecFixture(options?: { providerExitOwnership?: 'direct' }): { service: unknown; emit(row: unknown): Promise<void> };
      createSessionHooksFixture(): { service: { startServer: ReturnType<typeof vi.fn> } };
      createPluginContextFixture(terminal: unknown, events: unknown, overrides?: unknown): {
        agentRuntime: Pick<AgentSessionHostServices, 'transcripts'>;
        logger: AgentSessionRuntimeContext['services']['logger'];
      };
    };
    const sdk = await import(sdkPath) as { createClaudeAgentSdkTurnOperations(input: unknown): {
      beginProviderTurn(turnId: string): void;
      sendProviderTurnPrompt(text: string): Promise<unknown>;
      waitForProviderTurnCompletion(): Promise<void>;
    } };
    const native = await import(nativePath) as { createClaudeNativeSessionRuntimeFromOperations(
      operations: unknown, request: unknown, context: AgentSessionRuntimeContext,
    ): AgentSessionRuntime };
    const exec = fixtures.createSdkExecFixture(sharedState ? {} : undefined);
    const hooks = fixtures.createSessionHooksFixture();
    const terminal = fixtures.createTerminalHostFixture();
    const baseCtx = fixtures.createPluginContextFixture(terminal.service, fixtures.createEventsFixture().service);
    const signal = new AbortController().signal;
    let runtime: AgentSessionRuntime;
    // Fresh Sessions do not have a native id until the real runtime publishes
    // its proven identity. The Home metadata transport is the only substitute.
    let hostedMetadata = createTestMetadata({ machineId: 'machine-1', path: cwd, flavor: 'claude' });
    const metadataSession = { sessionId: 'claude-activity', updateMetadata: async (updater: (metadata: typeof hostedMetadata) => typeof hostedMetadata) => {
      hostedMetadata = updater(hostedMetadata);
    } };
    const sessionState = createCliRuntimeSessionStateBridge({ session: metadataSession,
      credentials: { token: 'hosted-test-account', encryption: null }, metadataPort: {
      update: async (_sessionId, updater) => {
        await delay(0);
        hostedMetadata = createTestMetadata(updater(hostedMetadata));
        return { ok: true, version: 1 };
      },
    } }).engine;
    // The durable Home write is the system boundary. Real publication and live-work owners consume its committed result.
    let tail: RuntimeActivitySnapshotTail = { sequence: 0, custody: null, settlement: null };
    const activity = createHostRuntimeActivityProjection({ sessionId: 'claude-activity', agentRuntimeApplicability: 'supported',
      enqueueRegisteredSessionStateFieldMutation: async mutation => {
        if (mutation.op.kind !== 'set') throw new Error('Expected an Activity snapshot');
        const value = SessionRuntimeActivitySnapshotSchema.parse(mutation.op.value);
        const revision = tail.sequence + 1;
        tail = { sequence: revision, custody: null, settlement: {
          identity: { mutationKey: mutation.mutationId, admissionOrder: revision }, desiredValue: value,
          result: 'applied', committedProjection: { ...value, observedAt: Date.now(), revision }, committedRevision: revision,
        } };
      },
    });
    const binding = activity.bindAgentRuntime({ applicability: 'supported' });
    const follow = createHostTerminalTranscriptFollowService({ signal,
      loadCommittedLocalIdBaseline: async () => ({ complete: true, localIds: new Set<string>() }),
      followProviderSession: async (request, listener) => {
        const target = await resolveTarget();
        if (target.status === 'unavailable') return target;
        // startDaemon's installed follow owner re-admits the hosted Session
        // through this loader before any provider page. Do not bypass that
        // boundary with a direct pageTranscript call or drop the real linked
        // identity normalizer from the execution surface.
        const hosted = await loadLinkedExternalSessionFromRaw({
          credentials: { token: 'hosted-test-account', encryption: null }, accountEncryptionMode: 'plain',
          rawSession: createSessionRecordFixture({ id: 'claude-activity', encryptionMode: 'plain',
            currentStorageState: 'hosted', metadata: JSON.stringify(hostedMetadata) }),
          expectedIdentity: { agentId: 'claude', machineId: 'machine-1', remoteSessionId, source: target.source },
        }, {
          resolveExternalSessionProviderOps: async () => ops,
          resolveExternalSessionSourceKeyOwner: async (agentId, source) => createExternalSessionSourceKeyOwnerFromAgentProjection({
            agents: [{ id: 'claude', richDefinition: { provenance: 'first_party',
              definition: readManifestAgentContribution(CLAUDE_PLUGIN_MANIFEST, 'claude') } }],
          }, agentId, source),
        });
        if (!hosted.ok) return { status: 'unavailable', code: hosted.errorCode };
        const page = await ops.pageTranscript!({ source: target.source, remoteSessionId,
          direction: request.replay === 'fresh' ? 'newer' : 'older', projection: 'terminal', maxItems: 200, maxBytes: 524_288 });
        if (!page.tailCursor) throw new Error('Expected an ordered source baseline');
        await listener({ kind: 'data', phase: 'initial_replay', providerSessionId: remoteSessionId,
          items: page.items.map(mapPluginExternalTerminalSourceItem), fromCursor: null, nextCursor: page.tailCursor });
        return { status: 'following', startingCursor: page.tailCursor, subscription: { dispose() {} } };
      },
      publish: createExternalSessionTerminalFollowProjector({ sessionId: 'claude-activity', agentId: 'claude',
        observeSourceTranscript: input => runtime.observeSourceTranscript!(input),
        // Transcript outbox delivery is another genuine Home transport boundary.
        projectRuntimeEvent: async (event, admission) => await projectRuntimeTranscriptEvent({
          session: { sessionId: 'claude-activity', enqueueUserTextMessageCommitted: async () => ({ persisted: true, delivered: true }),
            enqueueAgentMessageCommitted: async () => ({ persisted: true, delivered: true }) },
          provider: 'claude', event, admission,
        }),
      }),
    });
    const ctx = fixtures.createPluginContextFixture(terminal.service, fixtures.createEventsFixture().service, {
      exec: exec.service, sessionHooks: hooks.service,
      transcripts: { ...baseCtx.agentRuntime.transcripts,
        fileFollow: { follow: async (request: Parameters<typeof fileFollow.follow>[0]) => {
          const handle = await fileFollow.follow(request); fileHandles.push(handle); return handle;
        } },
        followSource: async (request: Parameters<NonNullable<AgentSessionHostServices['transcripts']['followSource']>>[0]) => {
        await unsubscribeIdentity.waitForProviderSessionIdPublication(request.providerSessionId, signal);
        const result = await follow.bindProviderSession({ agentId: 'claude', ...request });
        if (result.status === 'unavailable') throw new Error(result.code);
        return result.binding;
      } },
    });
    const operations = sdk.createClaudeAgentSdkTurnOperations({ ctx, directory: cwd, launchEnv: { CLAUDE_CONFIG_DIR: configDir },
      happierSessionId: 'claude-activity', permissionMode: 'default', enableSessionWorkState: true, enableSessionResumability: resumability });
    // Only host registration is substituted; native operations, source correlation and Activity publication remain real.
    const context = {
      services: { exec: exec.service, logger: baseCtx.logger },
      session: { services: { activeInput: { bind: () => ({ dispose() {} }), publishStatus() {} }, models: { bind: () => ({ dispose() {} }) } } },
    } as unknown as AgentSessionRuntimeContext;
    runtime = native.createClaudeNativeSessionRuntimeFromOperations(operations, {
      kind: 'create',
      sessionId: 'claude-activity',
      cwd,
      runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: { backendMode: 'agentSdk' } },
      launchEnvironment: { values: { CLAUDE_CONFIG_DIR: configDir }, unset: [] },
    }, context);
    hostedMetadata = createTestMetadata(applyRuntimeDescriptorSessionMetadata(hostedMetadata, runtime.runtimeDescriptorV1 ?? null));
    const hostOperations = createNativeAgentSessionOperations(runtime, 'claude-activity',
      undefined, undefined, undefined, undefined, undefined, {
        context, cwd, connectedAccounts: [],
        capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
        cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
      });
    // The host runtime feeds Activity and the runtime-publication observer from the same
    // event watch (runHostSessionRuntime publishHostRuntimeEvent).
    const unsubscribe = hostOperations.subscribeRuntimeEvents(event => {
      if (!('kind' in event)) return;
      void binding.observeEvent(event);
      unsubscribeIdentity.observeRuntimeEvent(event);
    });
    const unsubscribeIdentity = subscribeSessionRuntimePublicationToMetadata({ session: metadataSession, sessionState,
      runtime: hostOperations, providerSessionMetadataKey: 'claudeSessionId' });
    const queue = new MessageQueue2<string>(() => 'mode');
    const consumer = createSessionProviderInputConsumer({ messageQueue: queue, session: {
      waitForMetadataUpdate: () => new Promise<boolean>(() => {}), getMetadataSnapshot: () => ({}), getAgentStateSnapshot: () => ({}),
      readSubagentLiveWork: () => ({ state: 'settled', activeCount: 0 }), readRuntimeActivitySnapshotTail: () => tail,
      readPendingQueueStateForLiveWork: async () => ({ known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 1 }),
    } });
    const baselineErrors: unknown[] = [];
    const handlers = new Map<string, RpcHandler>();
    registerSessionProviderInputAdmissionRpc({ consumer, rpcHandlerRegistrar: {
      registerHandler: (method, handler) => { handlers.set(method, handler); },
    } });
    const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(42), pid: 42, startedBy: 'daemon', happySessionId: 'claude-activity' };
    const liveWork = createSessionLiveWorkProducer({ readSessions: () => [tracked],
      readActivity: () => requestSessionInputLiveWork({ callRpc: async (method, request) => handlers.get(method)!(request) }),
    });
    try {
      queue.pushImmediate('work', 'mode');
      await consumer.waitForNextInput({ abortSignal: signal });
      await hostOperations.sendTurnPrompt('work', { localId: 'work-1', turnId: 'turn-1' });
      const hookRequest = hooks.service.startServer.mock.calls[0]?.[0] as { onSessionHook(id: string, row: unknown): Promise<void> };
      await hookRequest.onSessionHook(remoteSessionId, { hook_event_name: 'SessionStart', source: 'startup',
        session_id: remoteSessionId, transcript_path: transcriptPath }).catch(error => baselineErrors.push(error));
      expect(baselineErrors).toEqual([]);
      if (timing === 'created after SessionStart') {
        await vi.waitFor(() => expect(tail.settlement?.committedProjection).toMatchObject({ state: 'unknown', activeCount: 0 }));
      }
      // Foreground input custody must stay active even though the background inventory can be idle.
      expect(await consumer.readLiveWork()).toMatchObject({ input: 'active' });
      expect(readSessionActivityEligibility(tracked, await liveWork.read())).toMatchObject({
        eligible: false, reasons: expect.arrayContaining([{ kind: 'working' }]),
      });
      await hookRequest.onSessionHook(remoteSessionId, { hook_event_name: 'UserPromptSubmit',
        session_id: remoteSessionId, prompt: 'work', transcript_path: transcriptPath });
      await mkdir(projectDir, { recursive: true });
      await appendFile(transcriptPath, JSON.stringify({ type: 'user', uuid: 'accepted-work',
        sessionId: remoteSessionId, timestamp: new Date().toISOString(), message: { content: 'work' } }) + '\n');
      for (const handle of fileHandles) await handle.drainNow();
      await exec.emit({ type: 'result', subtype: 'success', is_error: false, session_id: remoteSessionId,
        num_turns: 1, total_cost_usd: 0, duration_ms: 10, duration_api_ms: 8 });
      await operations.waitForProviderTurnCompletion();
      consumer.releaseInputBatch();
      expect(baselineErrors).toEqual([]);
      await vi.waitFor(async () => expect(await consumer.readLiveWork()).toMatchObject({ session: 'settled', input: 'settled', agents: 'settled', attention: 'settled' }));
      expect(tail.settlement?.committedProjection).toMatchObject({ state: 'idle', activeCount: 0 });
      const idle = readSessionActivityEligibility(tracked, await liveWork.read());
      expect(idle).toMatchObject({ eligible: true, settledAt: expect.any(Number) });
      expect(readSessionActivityEligibility(tracked, await liveWork.read())).toEqual(idle);
      expect(await resolveTarget()).toMatchObject({ status: 'resolved', ref: { agentId: 'claude', remoteSessionId },
        ...(longCwd ? { source: { projectId: nativeProjectId } } : {}) });
      await hostOperations.sendTurnPrompt('background work', { localId: 'work-2', turnId: 'turn-2' });
      await exec.emit({ type: 'system', subtype: 'task_started', session_id: remoteSessionId,
        task_id: 'child', task_type: 'local_agent', is_backgrounded: true });
      await vi.waitFor(async () => expect(await consumer.readLiveWork()).toMatchObject({ session: 'active' }));
      expect(tail.settlement?.committedProjection).toMatchObject({ state: 'active', activeCount: 1 });
      expect(readSessionActivityEligibility(tracked, await liveWork.read())).toMatchObject({
        eligible: false, reasons: expect.arrayContaining([{ kind: 'working' }]),
      });
      await exec.emit({ type: 'system', subtype: 'task_notification', session_id: remoteSessionId, task_id: 'child', status: 'completed' });
      await exec.emit({ type: 'result', subtype: 'success', is_error: false, session_id: remoteSessionId,
        num_turns: 1, total_cost_usd: 0, duration_ms: 10, duration_api_ms: 8 });
      await operations.waitForProviderTurnCompletion();
      await vi.waitFor(async () => expect(await consumer.readLiveWork()).toMatchObject({ session: 'settled', input: 'settled' }));
      if (sharedState && timing === 'existing' && longCwd) {
        const duplicate = join(nativeConfigDir, 'projects', '-unrelated-project');
        await mkdir(duplicate, { recursive: true });
        await writeFile(join(duplicate, `${remoteSessionId}.jsonl`),
          JSON.stringify({ type: 'user', uuid: 'unrelated', timestamp: new Date().toISOString(), message: { content: 'unrelated' } }) + '\n');

        const credentials = { token: 'hosted-test-account', encryption: null };
        const packed = buildSessionMetadataEnvelopeFields({
          credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
          writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
          metadata: hostedMetadata, agentState: {},
        });
        let retained = {
          ...createSessionNotificationContextFixture('claude-activity'),
          encryptionMode: 'plain' as const, currentStorageState: 'machine_only' as const,
          metadataLayoutVersion: 1, metadata: packed.sharedMetadata.ciphertext,
          ownerMetadata: packed.ownerMetadata, agentState: packed.agentState,
        };
        const exact = deriveLinkFromHostedMetadata(hostedMetadata);
        expect(exact).toMatchObject({
          machineId: 'machine-1', agentId: 'claude', remoteSessionId,
          source: { configDir, projectId: nativeProjectId },
        });
        if (!exact) throw new Error('Current native metadata lacks an exact External source');
        const definition = readManifestAgentContribution(CLAUDE_PLUGIN_MANIFEST, 'claude');
        const deps = {
          resolveExternalSessionProviderOps: async () => ops,
          resolveCurrentAgent: async () => ({ identity: { pluginId: CLAUDE_PLUGIN_MANIFEST.id, localId: 'claude' },
            sourceKinds: ['claudeConfig'] }),
          resolveSourceKeyOwner: (
            agentId: Parameters<typeof createExternalSessionSourceKeyOwnerFromAgentProjection>[1],
            source: Parameters<typeof createExternalSessionSourceKeyOwnerFromAgentProjection>[2],
          ) => Promise.resolve(createExternalSessionSourceKeyOwnerFromAgentProjection({
            agents: [{ id: 'claude', richDefinition: { provenance: 'first_party', definition } }],
          }, agentId, source)),
        };
        const read = vi.spyOn(axios, 'get').mockImplementation(async url => {
          expect(String(url)).toContain('/v2/sessions/claude-activity');
          return { status: 200, data: { session: retained } };
        });
        const write = vi.spyOn(axios, 'patch').mockImplementation(async (url, body) => {
          expect(new URL(String(url)).pathname).toBe('/v2/sessions/claude-activity');
          const patch = SessionMetadataTuplePatchV1Schema.parse(body);
          if (patch.mode !== 'owner') throw new Error('Expected owner metadata update');
          retained = { ...retained, metadataVersion: retained.metadataVersion + 1,
            metadata: patch.sharedMetadata.ciphertext, ownerMetadata: patch.ownerMetadata,
            agentState: patch.agentState.ciphertext };
          return { status: 200, data: { success: true, metadataLayoutVersion: 1,
            sharedMetadata: { version: retained.metadataVersion }, agentState: { version: retained.agentStateVersion } } };
        });
        try {
          const admission = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
          try {
            const input = { agentId: exact.agentId, source: exact.source, env: {} };
            await expect(validateExternalMachineSource(input)).rejects.toMatchObject({ code: 'source_invalid' });
            const retainedNative = {
              credentials, sessionId: retained.id, machineId: exact.machineId, remoteSessionId,
              accountEncryptionCurrentness: { mode: 'plain' as const, version: 1, updatedAt: 1,
                signingKeyFingerprint: null, contentKeyFingerprint: null,
                recipientEnvelopeReadiness: { status: 'unavailable' as const, reason: 'plain_account' as const } },
            };
            const validated = await validateExternalMachineSource({ ...input, retainedNative });
            expect(validated).toMatchObject({ ok: true, source: exact.source });
            if (!validated.ok) throw new Error(validated.error);
            await expect(validateExternalMachineSource({ ...input, retainedNative: { ...retainedNative, machineId: 'other-machine' } }))
              .resolves.toMatchObject({ ok: false, error: 'linked_session_identity_mismatch' });
            await expect(validateExternalMachineSource({ ...input, source: { ...exact.source, projectId: '-unrelated-project' }, retainedNative }))
              .resolves.toMatchObject({ ok: false, error: 'linked_session_identity_mismatch' });
            await expect(validateExternalMachineSource({ ...input, retainedNative: { ...retainedNative, requireLinked: true } }))
              .resolves.toMatchObject({ ok: false, error: 'linked_session_identity_mismatch' });
            await expect(ensureExternalSessionLink({
              ...exact, retainedSessionId: retained.id, credentials, source: validated.source,
              retainedNativeSession: validated.retainedNativeSession,
            }, deps)).resolves.toMatchObject({ sessionId: retained.id, created: false });
            await expect(validateExternalMachineSource({ ...input, retainedNative: { ...retainedNative, requireLinked: true } }))
              .resolves.toMatchObject({ ok: true, source: exact.source });
            expect(write).toHaveBeenCalledOnce();
          } finally {
            await admission.dispose();
          }
        } finally {
          read.mockRestore();
          write.mockRestore();
        }
        const loaded = await loadLinkedExternalSessionFromRaw({
          credentials, accountEncryptionMode: 'plain',
          rawSession: retained, machineId: 'machine-1', expectedIdentity: exact,
        }, { resolveExternalSessionProviderOps: deps.resolveExternalSessionProviderOps,
          resolveExternalSessionSourceKeyOwner: deps.resolveSourceKeyOwner });
        expect(loaded).toMatchObject({ ok: true, session: { rawSession: { id: retained.id } } });
        if (!loaded.ok) throw new Error(loaded.error);
        const page = await ops.pageTranscript!({
          source: loaded.session.source, remoteSessionId: loaded.session.remoteSessionId,
          direction: 'older', projection: 'terminal', maxItems: 200, maxBytes: 524_288,
        });
        expect(page.items.flatMap(item => item.localId ? [item.localId] : [])).toEqual([
          'claude-jsonl:main:user:history',
          'claude-jsonl:main:user:accepted-work',
        ]);
        await rm(transcriptPath);
        await expect(ops.resolveLinkIdentity!({ source: loaded.session.source, remoteSessionId, runtimeDescriptor: null }))
          .rejects.toMatchObject({ code: 'candidate_not_found' });
      }
    } finally {
      unsubscribeIdentity(); unsubscribe(); await hostOperations.resetOrDisposeRuntime(); await follow.releaseActiveBindings(); activity.dispose();
      for (const handle of fileHandles) await handle.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reports the attached OpenCode health refusal through the history response and lists again after recovery', async () => {
    const contributionPath = '../../../../../packages/plugins/opencode/src/agent/surfaces/sessions/external/contribution.js';
    const { createOpenCodeExternalSessionsContribution } = await import(contributionPath);
    const source = { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4096', directory: '/repo' };
    let healthy = false;
    const ops = providerOpsFromRealContribution(createOpenCodeExternalSessionsContribution({ env: {} }),
      { pluginId: OPENCODE_PLUGIN_MANIFEST.id, agentId: 'opencode' }, async () => async ({ pathAndQuery }) => {
        const path = pathAndQuery.split('?')[0];
        const response = path === '/api/health' && !healthy
          ? new Response('private proxy diagnostics', { status: 503 })
          : path === '/api/info' && healthy
            ? Response.json({ version: '2.6.7', pid: 123, urls: [], paths: {} })
            : path === '/api/session' && healthy
              ? Response.json({ data: [{ id: 'existing', time: { created: 1, updated: 2 }, location: { directory: '/repo' } }] })
              : new Response(null, { status: 404 });
        return { ok: response.ok, status: response.status, statusText: response.statusText,
          headers: Object.fromEntries(response.headers), body: response.body };
      });

    const refusal = await ops.listCandidates({ source, limit: 10 }).catch((error: unknown) =>
      mapExternalSessionProviderFailureToExternalSessionsError(error));
    expect(ExternalSessionsCandidatesListResponseSchema.parse(refusal)).toEqual({
      ok: false, errorCode: 'agent_error', error: 'opencode_managed_server_unhealthy', retryable: true,
    });

    healthy = true;
    await expect(ops.listCandidates({ source, limit: 10 })).resolves.toMatchObject({
      candidates: [{ remoteSessionId: 'existing' }],
    });
  });

  it('reopens the retained OpenCode Session from the exact store its native start selected', async () => {
    const assemblyPath = '../../../../../packages/plugins/opencode/src/agent/runtime/server/assembly.js';
    const fixturePath = '../../../../../packages/plugins/opencode/src/agent/runtime/server/assembly.managedServices.testkit.js';
    const contributionPath = '../../../../../packages/plugins/opencode/src/agent/surfaces/sessions/external/contribution.js';
    const { createOpenCodeServerRuntimeAssembly } = await import(assemblyPath);
    const { createContextFixture } = await import(fixturePath);
    const { createOpenCodeExternalSessionsContribution } = await import(contributionPath);
    const cwd = '/repo/isolated-project';
    const remoteSessionId = 'oc-started-native';
    const sessionId = 'retained-opencode-row';
    const nativeReads: string[] = [];
    let nativeStarted = false;
    const nativeRequest = async ({ pathAndQuery, method }: { pathAndQuery: string; method: string }) => {
      const path = pathAndQuery.split('?')[0];
      let body: unknown = {};
      let status = 200;
      if (path === '/session' && method === 'POST') {
        nativeStarted = true;
        body = { id: remoteSessionId, directory: cwd };
      } else if (path === '/api/info') {
        status = 404;
      } else if (path === '/global/health') {
        body = { healthy: true, version: '1.14.9' };
      } else if (path === `/session/${remoteSessionId}` && nativeStarted) {
        nativeReads.push(path);
        body = { id: remoteSessionId, directory: cwd, time: { created: 1 } };
      } else if (path === `/session/${remoteSessionId}/message` && nativeStarted) {
        nativeReads.push(path);
        body = [
          { info: { id: 'human', role: 'user', time: { created: 1 } },
            parts: [{ type: 'text', id: 'prompt', text: 'Start in the isolated store.' }] },
          { info: { id: 'agent', role: 'assistant', time: { created: 2 } },
            parts: [{ type: 'text', id: 'answer', text: 'Opened the isolated store.' }] },
        ];
      } else if (path?.startsWith('/experimental/session')) {
        throw new Error('Reopen searched the native store');
      }
      return { ok: status === 200, status, statusText: status === 200 ? 'OK' : 'Not Found',
        headers: { 'content-type': 'application/json' }, body: new Response(JSON.stringify(body)).body };
    };
    const assembly: { runtime: AgentSessionRuntime; dispose(): Promise<void> } =
      await createOpenCodeServerRuntimeAssembly({
        ctx: createContextFixture({ managedServerBaseUrl: 'http://127.0.0.1:49194', managedServerRequest: nativeRequest }),
        directory: cwd, happierSessionId: sessionId, endpoint: { mode: 'managed-spawn' },
        request: { kind: 'create', sessionId, cwd },
      });
    const presentation = await assembly.runtime.prepareTerminalPresentation?.();
    if (presentation?.kind !== 'provider_attach') throw new Error('Expected the native OpenCode descriptor');
    const descriptor = presentation.metadata.runtimeDescriptorV1;
    if (!descriptor) throw new Error('OpenCode did not publish its native runtime descriptor');
    let metadata = createTestMetadata(applyRuntimeDescriptorSessionMetadata({
      machineId: 'machine-1', path: cwd, flavor: 'opencode',
    }, descriptor));
    const metadataSession = { sessionId, updateMetadata: async (update: (value: typeof metadata) => typeof metadata) => {
      metadata = update(metadata);
    } };
    const credentials = { token: 'hosted-test-account', encryption: null };
    const sessionState = createCliRuntimeSessionStateBridge({ session: metadataSession, credentials, metadataPort: {
      update: async (_sessionId, update) => {
        metadata = createTestMetadata(update(metadata));
        return { ok: true, version: 1 };
      },
    } }).engine;
    const context = {
      session: { services: { activeInput: { bind: () => ({ dispose() {} }) }, models: { bind: () => ({ dispose() {} }) } } },
    } as unknown as AgentSessionRuntimeContext;
    const operations = createNativeAgentSessionOperations(assembly.runtime, sessionId,
      undefined, undefined, undefined, undefined, undefined, {
        context, cwd, connectedAccounts: [],
        capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
        cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
      });
    const observe = subscribeSessionRuntimePublicationToMetadata({ session: metadataSession, sessionState,
      runtime: operations, providerSessionMetadataKey: 'opencodeSessionId' });
    const stopWatch = operations.subscribeRuntimeEvents(event => {
      if ('kind' in event) observe.observeRuntimeEvent(event);
    });
    try {
      await observe.waitForProviderSessionIdPublication(remoteSessionId, new AbortController().signal);
      const exact = deriveLinkFromHostedMetadata(metadata, { requireExactSource: true });
      expect(exact?.source).toEqual({ kind: 'opencodeServer', managedEndpoint: true, directory: cwd });
      if (!exact) throw new Error('The fresh runtime did not record its native store');
      const contribution: AgentExternalSessionsContribution = createOpenCodeExternalSessionsContribution({ env: {} });
      const definition = readManifestAgentContribution(OPENCODE_PLUGIN_MANIFEST, 'opencode');
      const sourceKeyOwner = createExternalSessionSourceKeyOwnerFromAgentProjection({
        agents: [{ id: 'opencode', richDefinition: { provenance: 'first_party', definition } }],
      }, exact.agentId, exact.source);
      const surface = providerOpsFromRealContribution(contribution,
        { pluginId: OPENCODE_PLUGIN_MANIFEST.id, agentId: 'opencode' },
        async () => request => nativeRequest({ ...request, method: 'GET' }));
      const packed = buildSessionMetadataEnvelopeFields({
        credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
        writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), metadata, agentState: {},
      });
      const retained = { ...createSessionNotificationContextFixture(sessionId), encryptionMode: 'plain' as const,
        currentStorageState: 'machine_only' as const, metadataLayoutVersion: 1,
        metadata: packed.sharedMetadata.ciphertext, ownerMetadata: packed.ownerMetadata, agentState: packed.agentState };
      const loaded = await loadLinkedExternalSessionFromRaw({
        rawSession: retained, credentials, accountEncryptionMode: 'plain', machineId: exact.machineId, expectedIdentity: exact,
      }, { resolveExternalSessionProviderOps: async () => surface, resolveExternalSessionSourceKeyOwner: async () => sourceKeyOwner });
      if (!loaded.ok) throw new Error(loaded.error);
      expect(loaded.session.rawSession.id).toBe(sessionId);
      const page = await surface.pageTranscript!({
        source: loaded.session.source, remoteSessionId: loaded.session.remoteSessionId, direction: 'older',
        maxItems: 10, maxBytes: 524_288,
      });
      expect(page.hasMore).toBe(false);
      expect(page.items.map(({ raw }) => JSON.stringify(raw)).join(' ')).toContain('Start in the isolated store.');
      expect(page.items.map(({ raw }) => JSON.stringify(raw)).join(' ')).toContain('Opened the isolated store.');
      expect(nativeReads).toContain(`/session/${remoteSessionId}`);
    } finally {
      stopWatch();
      observe();
      await assembly.dispose();
    }
  });

  it('preserves portable list cursors, successful single use, cancellation and retirement', async () => {
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async ({ cursor }) => ({
        candidates: [cursor
          ? { remoteSessionId: 'oldest', updatedAtMs: 1 }
          : { remoteSessionId: 'newest', updatedAtMs: 2 }],
        nextCursor: cursor ? null : 'native:2',
      }),
      pageTranscript: async () => ({ items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    let current = true;
    const adapter = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()], account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => current, resolveProviderOps: async () => ops,
    });
    const pages = [];
    for (let index = 0; index < 3; index += 1) {
      pages.push(await adapter.authorService.list({ agentId: 'codex', limit: 1, maxBytes: 4096 }));
    }
    const first = pages[0]!;
    expect(first.items.map((item) => item.ref.remoteSessionId)).toEqual(['newest']);
    expect(first.nextCursor).toMatch(/^plugin_external_sessions_v1_/);
    const tail = await adapter.authorService.list({ agentId: 'codex', cursor: first.nextCursor!, limit: 1, maxBytes: 4096 });
    expect(tail.items.map((item) => item.ref.remoteSessionId)).toEqual(['oldest']);
    expect(tail.nextCursor).toBeNull();
    await expect(adapter.authorService.list({ agentId: 'codex', cursor: first.nextCursor! })).rejects.toMatchObject({ code: 'plugin_external_cursor_invalid' });
    const abort = new AbortController();
    abort.abort();
    await expect(adapter.authorService.list({ agentId: 'codex', cursor: pages[1]!.nextCursor! }, { signal: abort.signal })).rejects.toMatchObject({ code: 'plugin_operation_aborted' });
    await expect(adapter.authorService.list({ agentId: 'codex', cursor: pages[1]!.nextCursor! })).resolves.toMatchObject({ items: [{ ref: { remoteSessionId: 'oldest' } }] });
    current = false;
    await expect(adapter.authorService.list({ agentId: 'codex', cursor: pages[2]!.nextCursor! })).rejects.toMatchObject({ code: 'plugin_generation_retired' });
  });

  it('composes opaque configured sources into the native adapter and retires on account drift', async () => {
    let currentBasis = {
      accountSettingsRevision: 'account:1',
    };
    const listCandidates = vi.fn<ExternalSessionProviderOps['listCandidates']>(async (_params) => ({
      candidates: [{ remoteSessionId: 'remote-1', title: 'Remote', updatedAtMs: 1 }],
      nextCursor: null,
    }));
    const validateSource = vi.fn(async (
      { source }: Parameters<ExternalSessionProviderOps['validateSource']>[0],
    ) => ({ ok: true as const, source }));
    const ops: ExternalSessionProviderOps = {
      validateSource,
      listCandidates,
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const adapter = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: currentBasis,
      readCurrentBasis: () => currentBasis,
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
    });
    expect(validateSource).toHaveBeenCalledOnce();

    const listed = await adapter.authorService.list();
    expect(listed.items[0]?.ref).toMatchObject({
      agentId: 'codex',
      sourceId: 'codexHome:user:::',
      remoteSessionId: 'remote-1',
    });
    expect(listCandidates).toHaveBeenCalledOnce();
    expect(validateSource).toHaveBeenCalledOnce();

    currentBasis = { ...currentBasis, accountSettingsRevision: 'account:2' };
    expect((await adapter.authorService.capabilities()).list).toEqual({ status: 'unavailable', code: 'plugin_generation_retired' });
    await expect(adapter.authorService.list()).rejects.toMatchObject({ code: 'plugin_generation_retired' });
  });

  it('serves activity-ordered Agent pages through the canonical candidate owner and keeps their checkpoints across compositions', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-configured-candidate-index-'));
    try {
      const checkpointsSeen: unknown[] = [];
      const listCandidates = vi.fn<ExternalSessionProviderOps['listCandidates']>(async ({ cursor, readCandidateIndexState }) => {
        const rows = [
          { remoteSessionId: 'newest', updatedAtMs: 2 },
          { remoteSessionId: 'oldest', updatedAtMs: 1 },
        ];
        const offset = cursor === 'after:1' ? 1 : 0;
        const row = rows[offset]!;
        checkpointsSeen.push(readCandidateIndexState?.({ remoteSessionId: row.remoteSessionId }) ?? null);
        return {
          candidates: [{ ...row, title: 'Private title', candidateIndexState: { v: 1, head: row.remoteSessionId } }],
          nextCursor: offset === 0 ? 'after:1' : null,
        };
      });
      const ops: ExternalSessionProviderOps = {
        validateSource: async ({ source }) => ({ ok: true, source }),
        listCandidates,
        resolveLinkIdentity: async ({ source, remoteSessionId }) => ({
          source,
          remoteSessionId,
        }),
        pageTranscript: async () => ({
          items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
        }),
        readAfterTranscript: async () => ({ outcome: 'already_current' }),
      };
      const createAdapter = async () => await createConfiguredPluginExternalSessionsAdapter({
        agents: [agent()],
        account: { connectedServicesV2: [] },
        basis: { accountSettingsRevision: 'account:1' },
        readCurrentBasis: () => ({
          accountSettingsRevision: 'account:1',
        }),
        isCurrent: () => true,
        activeServerDir,
        resolveProviderOps: async () => ops,
      });
      const adapter = await createAdapter();

      // Each public page is one Agent call in the Agent's activity order; no
      // preparation round-trips precede the first rows.
      const firstPage = await adapter.authorService.list();
      expect(firstPage.items).toMatchObject([{ ref: { remoteSessionId: 'newest' }, title: 'Private title' }]);
      expect(firstPage.nextCursor).toMatch(/^plugin_external_sessions_v1_/);
      await expect(adapter.authorService.list({ cursor: firstPage.nextCursor! })).resolves.toMatchObject({
        items: [{ ref: { remoteSessionId: 'oldest' }, title: 'Private title' }],
      });
      expect(listCandidates.mock.calls
        .filter(([request]) => request.searchTerm === undefined)
        .map(([request]) => request.cursor ?? null)).toEqual([null, 'after:1']);
      expect(checkpointsSeen).toEqual([null, null]);
      expect(await listCandidateIndexFiles(activeServerDir)).toHaveLength(1);
      adapter.dispose();
      await delay(50);
      expect(await listCandidateIndexFiles(activeServerDir)).toHaveLength(1);

      // A successor composition hands the Agent the checkpoints the first one
      // recorded, so no shown row's head is read again.
      const successor = await createAdapter();
      await expect(successor.authorService.list()).resolves.toMatchObject({
        items: [{ ref: { remoteSessionId: 'newest' }, title: 'Private title' }],
      });
      expect(checkpointsSeen.at(-1)).toEqual({ v: 1, head: 'newest' });
      successor.dispose();
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('finishes an admitted candidate query without reviving its disposed composition', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-retired-candidate-index-'));
    try {
      let enteredResolve!: () => void;
      let releaseResolve!: () => void;
      const entered = new Promise<void>((resolve) => { enteredResolve = resolve; });
      const release = new Promise<void>((resolve) => { releaseResolve = resolve; });
      const ops: ExternalSessionProviderOps = {
        validateSource: async ({ source }) => ({ ok: true, source }),
        listCandidates: async () => {
          enteredResolve();
          await release;
          return {
            candidates: [{ remoteSessionId: 'retired', updatedAtMs: 1 }],
            nextCursor: 'after:1',
          };
        },
        resolveLinkIdentity: async ({ source, remoteSessionId }) => ({ source, remoteSessionId }),
        pageTranscript: async () => ({
          items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
        }),
        readAfterTranscript: async () => ({ outcome: 'already_current' }),
      };
      const basis = { accountSettingsRevision: 'account:1' };
      const adapter = await createConfiguredPluginExternalSessionsAdapter({
        agents: [agent()],
        account: { connectedServicesV2: [] },
        basis,
        readCurrentBasis: () => basis,
        isCurrent: () => true,
        activeServerDir,
        resolveProviderOps: async () => ops,
      });

      const listing = adapter.authorService.list();
      await Promise.race([
        entered,
        delay(2_000).then(() => {
          throw new Error('retirement race never entered the source query');
        }),
      ]);
      adapter.dispose();
      releaseResolve();
      // The admitted query finishes with the Agent's page; the disposed
      // composition is not revived for a later request.
      await expect(listing).resolves.toMatchObject({
        items: [{ ref: { remoteSessionId: 'retired' } }],
        nextCursor: expect.stringMatching(/^plugin_external_sessions_v1_/),
      });
      await expect(adapter.authorService.list()).rejects.toMatchObject({ code: 'plugin_generation_retired' });
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('qualifies a public takeover ref through the current identity owner without listing candidates', async () => {
    const listCandidates = vi.fn<ExternalSessionProviderOps['listCandidates']>(async () => {
      throw new Error('public takeover must not re-list candidates');
    });
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates,
      resolveLinkIdentity: async ({ source, remoteSessionId }) => ({
        source: {
          ...source,
          conversationId: 'takeover-current',
        },
        remoteSessionId,
      }),
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const basis = {
      accountSettingsRevision: 'account:1',
    };
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis,
      readCurrentBasis: () => basis,
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
    });

    await expect(composition.resolveAuthorSource({
      agentId: 'codex',
      sourceId: 'codexHome:user:::',
      remoteSessionId: 'remote-1',
    })).resolves.toEqual({
      source: {
        kind: 'codexHome',
        home: 'user',
        conversationId: 'takeover-current',
      },
    });
    expect(listCandidates).not.toHaveBeenCalled();
  });

  it('projects follow through the canonical host owner without accepting the deprecated provider lease', async () => {
    const dispose = vi.fn();
    const followTranscript = vi.fn(async () => ({
      status: 'following' as const,
      startingCursor: 'cursor-tail',
      subscription: { dispose },
    }));
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({
        candidates: [{ remoteSessionId: 'remote-1', updatedAtMs: 1 }],
        nextCursor: null,
      }),
      resolveLinkIdentity: resolveExactLinkIdentity,
      pageTranscript: async () => ({ items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const adapter = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
      followTranscript,
    });

    expect((await adapter.authorService.capabilities()).follow).toEqual({ status: 'available' });
    const listed = await adapter.authorService.list();
    expect(listed.items[0]?.capabilities).toContain('follow');
    const result = await adapter.compositionPort.followTranscript({
      ref: listed.items[0]!.ref,
      source: { kind: 'codexHome', home: 'user' },
    }, {}, vi.fn());
    expect(result.status).toBe('following');
    if (result.status === 'following') await result.subscription.dispose();
    expect(followTranscript).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
    expect(ops).not.toHaveProperty('acquireFollowLease');
  });

  it('delivers a deeply nested valid follow event instead of reclassifying it as invalid', async () => {
    // The canonical transcript value contract carries no generic depth quota,
    // so the author follow-event byte bound must be measured iteratively.
    let deep: unknown = 'leaf';
    for (let depth = 0; depth < 7_000; depth += 1) deep = { nested: deep };
    const dispose = vi.fn();
    const followTranscript = vi.fn(async (input: Readonly<{
      listener(event: HostExternalTranscriptFollowEvent): void | Promise<void>;
    }>) => {
      await input.listener({
        kind: 'data',
        items: [{ id: 'message-deep', kind: 'event', data: deep }],
        fromCursor: null,
        nextCursor: 'cursor-1',
      } as HostExternalTranscriptFollowEvent);
      return { status: 'following' as const, startingCursor: 'cursor-1', subscription: { dispose } };
    });
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({
        candidates: [{ remoteSessionId: 'remote-1', updatedAtMs: 1 }],
        nextCursor: null,
      }),
      resolveLinkIdentity: resolveExactLinkIdentity,
      pageTranscript: async () => ({ items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const adapter = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
      followTranscript,
    });

    const listed = await adapter.authorService.list();
    const events: unknown[] = [];
    const result = await adapter.authorService.followTranscript(
      listed.items[0]!.ref,
      {},
      (event) => { events.push(event); },
    );

    expect(result.status).toBe('following');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'data', items: [{ id: 'message-deep', kind: 'event' }] });
    if (result.status === 'following') await result.subscription.dispose();
  });

  it('splits stable-ref author operations from the source-bearing Runtime composition port', async () => {
    const dispose = vi.fn(async () => undefined);
    const privateFailure = new Promise<Error>(() => undefined);
    const followTranscript = vi.fn(async (input: Readonly<{
      listener(event: HostExternalTranscriptFollowEvent): void | Promise<void>;
    }>) => {
      await input.listener({
        kind: 'resyncRequired',
        reason: 'providerTruncated',
        cursor: 'cursor-tail',
      });
      return {
        status: 'following' as const,
        startingCursor: 'cursor-tail',
        subscription: { dispose },
        failure: privateFailure,
      };
    });
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({
        candidates: [{ remoteSessionId: 'remote-1', updatedAtMs: 1 }],
        nextCursor: null,
      }),
      resolveLinkIdentity: async ({ source, remoteSessionId }) => ({
        source,
        remoteSessionId,
      }),
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
      followTranscript,
    });

    expect(Reflect.ownKeys(composition.authorService).sort()).toEqual([
      'attach',
      'capabilities',
      'closeList',
      'followTranscript',
      'list',
      'readTranscript',
      'takeover',
    ]);
    expect(Reflect.get(composition.authorService, 'resolveFollowTarget')).toBeUndefined();
    expect(Reflect.ownKeys(composition.compositionPort).sort()).toEqual([
      'followTranscript',
      'resolveFollowTarget',
      'resolveSourceIdentity',
    ]);
    expect(Reflect.get(composition.compositionPort, 'list')).toBeUndefined();
    expect(Reflect.get(composition.compositionPort, 'attach')).toBeUndefined();
    expect(Reflect.get(composition.compositionPort, 'readTranscript')).toBeUndefined();

    const listed = await composition.authorService.list();
    const ref = listed.items[0]!.ref;
    await expect(composition.authorService.takeover(ref, {
      targetStorageMode: 'persisted',
      idempotencyKey: 'author-key-1',
    })).rejects.toMatchObject({
      code: 'plugin_external_takeover_contextual_admission_unavailable',
    });
    expect((await composition.authorService.capabilities()).takeover).toEqual({
      status: 'unavailable',
      code: 'plugin_external_takeover_contextual_admission_unavailable',
    });
    expect(listed.items[0]!.capabilities).not.toContain('takeover');
    const publicListener = vi.fn();
    const publicFollow = await composition.authorService.followTranscript(ref, {}, publicListener);
    expect(publicFollow.status).toBe('following');
    expect(publicFollow).not.toHaveProperty('failure');
    expect(publicListener).toHaveBeenCalledWith({
      kind: 'terminated',
      reason: 'resyncRequired',
      cursor: 'cursor-tail',
    });
    if (publicFollow.status === 'following') await publicFollow.subscription.dispose();
    expect(followTranscript).toHaveBeenNthCalledWith(1, expect.objectContaining({
      ref,
      source: { kind: 'codexHome', home: 'user' },
    }));

    const target = await composition.compositionPort.resolveFollowTarget({
      agentId: ref.agentId,
      remoteSessionId: ref.remoteSessionId,
    });
    expect(target).toMatchObject({ status: 'resolved', ref });
    if (target.status !== 'resolved') throw new Error('Expected a private follow target');
    const privateListener = vi.fn();
    const privateFollow = await composition.compositionPort.followTranscript(target, {}, privateListener);
    expect(privateFollow.status).toBe('following');
    expect(privateFollow).toHaveProperty('failure', privateFailure);
    expect(privateListener).toHaveBeenCalledWith({
      kind: 'resyncRequired',
      reason: 'providerTruncated',
      cursor: 'cursor-tail',
    });
    if (privateFollow.status === 'following') await privateFollow.subscription.dispose();
    expect(followTranscript).toHaveBeenCalledTimes(2);

    composition.dispose();
    await expect(composition.authorService.list()).rejects.toMatchObject({
      code: 'plugin_generation_retired',
    });
  });

  it('binds contextual durable takeover without exposing the legacy host operation', async () => {
    const takeover = vi.fn<ContextualExternalSessionTakeoverAdapter['takeover']>(async () => ({
      sessionId: 'linked-1',
      operationId: 'external-takeover:operation-1',
      revision: 1,
    }));
    const ops: ExternalSessionProviderOps = {
      externalSessionTakeoverAdmitted: true,
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({
        candidates: [{ remoteSessionId: 'remote-1', updatedAtMs: 1 }],
        nextCursor: null,
      }),
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
      contextualTakeover: { takeover },
    });
    const listed = await composition.authorService.list();
    const ref = listed.items[0]!.ref;

    expect((await composition.authorService.capabilities()).takeover).toEqual({
      status: 'available',
      storageModes: ['external-linked', 'persisted'],
    });
    expect(listed.items[0]!.capabilities).not.toContain('takeover');
    expect(listed.items[0]!.takeover).toEqual({
      status: 'available',
      storageModes: ['external-linked', 'persisted'],
    });
    await expect(composition.authorService.takeover(ref, {
      targetStorageMode: 'persisted',
      idempotencyKey: 'author-key-1',
    })).resolves.toEqual({
      sessionId: 'linked-1',
      operationId: 'external-takeover:operation-1',
      revision: 1,
    });
    expect(takeover).toHaveBeenCalledWith(ref, {
      targetStorageMode: 'persisted',
      idempotencyKey: 'author-key-1',
    }, expect.objectContaining({
      retirementSignal: expect.any(AbortSignal),
      isCurrent: expect.any(Function),
    }));
    const takeoverOptions = takeover.mock.calls[0]![2];
    expect(takeoverOptions?.signal).toBeUndefined();
    expect(takeoverOptions?.retirementSignal?.aborted).toBe(false);
    expect(takeoverOptions?.isCurrent?.()).toBe(true);
    expect(Reflect.get(composition.compositionPort, 'takeover')).toBeUndefined();
    composition.dispose();
    expect(takeoverOptions?.retirementSignal?.aborted).toBe(true);
  });

  it('withholds every takeover storage mode from an Agent whose generation admitted no takeover contribution', async () => {
    const takeover = vi.fn<ContextualExternalSessionTakeoverAdapter['takeover']>(async () => ({
      sessionId: 'linked-1',
      operationId: 'external-takeover:operation-1',
      revision: 1,
    }));
    // External Sessions sources list normally, but this Agent leaf never registered an
    // `externalSessionTakeover` contribution (the Antigravity shape): its
    // takeover launch would always fail after durable admission.
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({
        candidates: [{ remoteSessionId: 'remote-1', updatedAtMs: 1 }],
        nextCursor: null,
      }),
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
      contextualTakeover: { takeover },
    });

    expect((await composition.authorService.capabilities()).takeover).toEqual({
      status: 'unavailable',
      code: 'plugin_external_agent_unavailable',
    });
    const listed = await composition.authorService.list();
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]!.takeover).toEqual({
      status: 'unavailable',
      code: 'plugin_external_agent_unavailable',
    });
    expect(takeover).not.toHaveBeenCalled();
  });

  it('binds distinct caller principals to one current-global source controller', async () => {
    const alphaTakeover = vi.fn(async () => ({
      sessionId: 'linked-1', operationId: 'operation-alpha', revision: 1,
    }));
    const betaTakeover = vi.fn(async () => ({
      sessionId: 'linked-1', operationId: 'operation-beta', revision: 1,
    }));
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({
        candidates: [{ remoteSessionId: 'remote-global', updatedAtMs: 1 }],
        nextCursor: null,
      }),
      resolveLinkIdentity: resolveExactLinkIdentity,
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
    });
    const alpha = composition.bindAuthorService({ takeover: alphaTakeover });
    const beta = composition.bindAuthorService({ takeover: betaTakeover });

    expect(Reflect.ownKeys(alpha).sort()).toEqual([
      'attach', 'capabilities', 'closeList', 'followTranscript', 'list', 'readTranscript', 'takeover',
    ]);
    const [alphaList, betaList] = await Promise.all([alpha.list(), beta.list()]);
    expect(alphaList.items[0]?.ref).toEqual(betaList.items[0]?.ref);
    const ref = alphaList.items[0]!.ref;
    await alpha.takeover(ref, {
      targetStorageMode: 'persisted',
      idempotencyKey: 'same-opaque-key',
    });
    await beta.takeover(ref, {
      targetStorageMode: 'persisted',
      idempotencyKey: 'same-opaque-key',
    });

    expect(alphaTakeover).toHaveBeenCalledOnce();
    expect(betaTakeover).toHaveBeenCalledOnce();
    composition.dispose();
    await expect(alpha.list()).rejects.toMatchObject({ code: 'plugin_generation_retired' });
    await expect(beta.list()).rejects.toMatchObject({ code: 'plugin_generation_retired' });
  });

  it('preserves one opaque logical ref through filtered list, attach, read, follow, and takeover without leaking the private source', async () => {
    const sourceId = 'codexHome:user:::';
    const ref = Object.freeze({
      agentId: 'codex',
      sourceId,
      remoteSessionId: 'remote:session/%?=+#[]',
    });
    const dispose = vi.fn(async () => undefined);
    const attach = vi.fn(async () => ({ sessionId: 'linked-1' }));
    const followTranscript = vi.fn(async (input: Readonly<{
      listener(event: HostExternalTranscriptFollowEvent): void | Promise<void>;
    }>) => {
      await input.listener({
        kind: 'data',
        items: [{
          id: 'message-1',
          localId: 'provider-fact-1',
          userProjection: 'source_fact',
          kind: 'user',
          data: { text: 'hello' },
        }],
        fromCursor: null,
        nextCursor: 'cursor-1',
      });
      return {
        status: 'following' as const,
        startingCursor: 'cursor-1',
        subscription: { dispose },
      };
    });
    const takeover = vi.fn<ContextualExternalSessionTakeoverAdapter['takeover']>(async () => ({
      sessionId: 'linked-1',
      operationId: 'operation-1',
      revision: 1,
    }));
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({
        candidates: [{ remoteSessionId: ref.remoteSessionId, updatedAtMs: 1 }],
        nextCursor: null,
      }),
      resolveLinkIdentity: resolveExactLinkIdentity,
      pageTranscript: async () => ({
        items: [{
          id: 'message-1',
          localId: 'provider-fact-1',
          userProjection: 'source_fact',
          createdAtMs: 1,
          raw: { role: 'user', content: { type: 'text', text: 'hello' } },
        }],
        nextCursor: null,
        tailCursor: 'cursor-1',
        hasMore: false,
        truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
      attach,
      followTranscript,
      contextualTakeover: { takeover },
    });

    const listed = await composition.authorService.list({ agentId: ref.agentId, sourceId });
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]!.ref).toEqual(ref);
    const attached = await composition.authorService.attach(listed.items[0]!.ref);
    const transcript = await composition.authorService.readTranscript(listed.items[0]!.ref, {
      mode: 'page',
      direction: 'older',
    });
    const events: HostExternalTranscriptFollowEvent[] = [];
    const followed = await composition.authorService.followTranscript(
      listed.items[0]!.ref,
      {},
      (event) => {
        events.push(event);
      },
    );
    const takenOver = await composition.authorService.takeover(listed.items[0]!.ref, {
      targetStorageMode: 'persisted',
      idempotencyKey: 'author-key-1',
    });

    expect(attached).toEqual({ sessionId: 'linked-1' });
    expect(transcript).toMatchObject({
      mode: 'page',
      items: [{ id: 'message-1', kind: 'user', data: { role: 'user', text: 'hello' } }],
    });
    expect(events).toEqual([{
      kind: 'data',
      items: [{ id: 'message-1', kind: 'user', data: { text: 'hello' } }],
      fromCursor: null,
      nextCursor: 'cursor-1',
    }]);
    expect(followed).toMatchObject({ status: 'following', startingCursor: 'cursor-1' });
    expect(takenOver).toEqual({ sessionId: 'linked-1', operationId: 'operation-1', revision: 1 });
    expect(takeover).toHaveBeenCalledWith(ref, {
      targetStorageMode: 'persisted',
      idempotencyKey: 'author-key-1',
    }, expect.objectContaining({
      retirementSignal: expect.any(AbortSignal),
      isCurrent: expect.any(Function),
    }));

    const authorVisible = { listed, attached, transcript, events, followed, takenOver };
    expect(JSON.stringify(authorVisible)).not.toContain('"kind":"codexHome"');
    expect(JSON.stringify(authorVisible)).not.toContain('"home":"user"');
    expect(JSON.stringify(authorVisible)).not.toContain('"localId"');
    expect(JSON.stringify(authorVisible)).not.toContain('"userProjection"');
    if (followed.status === 'following') await followed.subscription.dispose();
  });

  it('rejects caller-selected private authority at the author boundary before host or provider effects', async () => {
    const listCandidates = vi.fn(async () => ({
      candidates: [{ remoteSessionId: 'remote-1', updatedAtMs: 1 }],
      nextCursor: null,
    }));
    const attach = vi.fn(async () => ({ sessionId: 'must-not-attach' }));
    const takeover = vi.fn(async () => ({
      sessionId: 'must-not-take-over',
      operationId: 'must-not-create-operation',
      revision: 0,
    }));
    const validateSource = vi.fn(async (
      { source }: Parameters<ExternalSessionProviderOps['validateSource']>[0],
    ) => ({ ok: true as const, source }));
    const ops: ExternalSessionProviderOps = {
      validateSource,
      listCandidates,
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
      attach,
      contextualTakeover: { takeover },
    });
    validateSource.mockClear();
    const privateRef = {
      agentId: 'codex',
      sourceId: 'codexHome:user:::',
      remoteSessionId: 'remote-1',
      source: { kind: 'codexHome', home: 'attacker-selected' },
      machineId: 'machine-private',
      generation: 'generation-private',
      linkData: { private: true },
      operation: { operationId: 'operation-private' },
    };

    await expect(composition.authorService.attach(privateRef as never)).rejects.toMatchObject({
      code: 'plugin_external_ref_invalid',
    });
    await expect(composition.authorService.readTranscript(privateRef as never, {
      mode: 'page',
      direction: 'older',
    })).rejects.toMatchObject({ code: 'plugin_external_ref_invalid' });
    await expect(composition.authorService.takeover(privateRef as never, {
      targetStorageMode: 'persisted',
      idempotencyKey: 'private-ref-rejection',
    })).rejects.toMatchObject({ code: 'plugin_external_ref_invalid' });
    await expect(composition.authorService.list({
      sourceId: 'codexHome:user:::',
      source: { kind: 'codexHome', home: 'attacker-selected' },
      machineId: 'machine-private',
    } as never)).rejects.toMatchObject({ code: 'plugin_external_list_query_invalid' });
    const ref = {
      agentId: 'codex', sourceId: 'codexHome:user:::', remoteSessionId: 'remote-1',
    } as const;
    await expect(composition.authorService.readTranscript(ref, {
      mode: 'page',
      direction: 'older',
      source: { kind: 'codexHome', home: 'attacker-selected' },
      path: '/private/transcript.jsonl',
    } as never)).rejects.toMatchObject({
      code: 'plugin_external_transcript_query_invalid',
    });
    await expect(composition.authorService.takeover(ref, {
      targetStorageMode: 'persisted',
      targetDirectory: '/local/selected/workspace',
      idempotencyKey: 'private-request-rejection',
      operation: {
        operationId: 'caller-selected-operation',
        claim: 'caller-selected-claim',
      },
    } as never)).rejects.toMatchObject({
      code: 'plugin_external_takeover_request_invalid',
    });
    expect({
      listCandidates: listCandidates.mock.calls.length,
      validateSource: validateSource.mock.calls.length,
      attach: attach.mock.calls.length,
      takeover: takeover.mock.calls.length,
    }).toEqual({ listCandidates: 0, validateSource: 0, attach: 0, takeover: 0 });
  });

  it('strict-validates author list and transcript identities and cursors before current-source effects', async () => {
    const listCandidates = vi.fn(async () => ({
      candidates: [{ remoteSessionId: 'remote:session/%?=+#[]', updatedAtMs: 1 }],
      nextCursor: null,
    }));
    const pageTranscript = vi.fn(async () => ({
      items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
    }));
    const readAfterTranscript = vi.fn(async () => ({ outcome: 'already_current' as const }));
    const validateSource = vi.fn(async (
      { source }: Parameters<ExternalSessionProviderOps['validateSource']>[0],
    ) => ({ ok: true as const, source }));
    const readCurrentBasis = vi.fn(() => ({
      accountSettingsRevision: 'account:1',
    }));
    const isCurrent = vi.fn(() => true);
    const ops: ExternalSessionProviderOps = {
      validateSource,
      listCandidates,
      pageTranscript,
      readAfterTranscript,
    };
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis,
      isCurrent,
      resolveProviderOps: async () => ops,
    });
    const ref = {
      agentId: 'codex', sourceId: 'codexHome:user:::', remoteSessionId: 'remote-1',
    } as const;
    const hostQualifiedCursorPrefix = 'happier_external_cursor_v1:';
    const maximumPageCursor = `${hostQualifiedCursorPrefix}${'p'.repeat(4_096 - hostQualifiedCursorPrefix.length)}`;
    const maximumReadAfterCursor = `${hostQualifiedCursorPrefix}${'r'.repeat(4_096 - hostQualifiedCursorPrefix.length)}`;
    const hostQualifiedContinuationCursor = `${hostQualifiedCursorPrefix}${'a'.repeat(4_096 - hostQualifiedCursorPrefix.length)}`;
    const rawNativeCursor = "cursor:v1::/%?=+#[]@!$&'()*+,;";
    const effectCounts = () => ({
      isCurrent: isCurrent.mock.calls.length,
      readCurrentBasis: readCurrentBasis.mock.calls.length,
      validateSource: validateSource.mock.calls.length,
      listCandidates: listCandidates.mock.calls.length,
      pageTranscript: pageTranscript.mock.calls.length,
      readAfterTranscript: readAfterTranscript.mock.calls.length,
    });
    const resetEffects = () => {
      isCurrent.mockClear();
      readCurrentBasis.mockClear();
      validateSource.mockClear();
      listCandidates.mockClear();
      pageTranscript.mockClear();
      readAfterTranscript.mockClear();
    };
    const noEffects = {
      isCurrent: 0,
      readCurrentBasis: 0,
      validateSource: 0,
      listCandidates: 0,
      pageTranscript: 0,
      readAfterTranscript: 0,
    };
    resetEffects();

    for (const agentId of ['', ' codex ', 'a'.repeat(MAX_AGENT_ROUTING_ID_BYTES + 1)]) {
      await expect(composition.authorService.list({ agentId })).rejects.toMatchObject({
        code: 'plugin_external_list_query_invalid',
      });
    }
    for (const sourceId of ['', ' codexHome:user::: ', 's'.repeat(2_001)]) {
      await expect(composition.authorService.list({ sourceId })).rejects.toMatchObject({
        code: 'plugin_external_list_query_invalid',
      });
    }
    for (const cursor of [
      '',
      ' cursor:v1::/%?=+#[] ',
      'c'.repeat(4_097),
      'plugin_external_sessions_v1_missing',
    ]) {
      await expect(composition.authorService.list({ cursor })).rejects.toMatchObject({
        code: 'plugin_external_list_query_invalid',
      });
      await expect(composition.authorService.readTranscript(ref, {
        mode: 'page', direction: 'older', cursor,
      })).rejects.toMatchObject({
        code: 'plugin_external_transcript_query_invalid',
      });
      await expect(composition.authorService.readTranscript(ref, {
        mode: 'readAfter', cursor,
      })).rejects.toMatchObject({
        code: 'plugin_external_transcript_query_invalid',
      });
    }
    await expect(composition.authorService.list({ cursor: rawNativeCursor })).rejects.toMatchObject({
      code: 'plugin_external_list_query_invalid',
    });
    expect(effectCounts()).toEqual(noEffects);
    await expect(composition.authorService.readTranscript(ref, {
      mode: 'page', direction: 'older', cursor: rawNativeCursor,
    })).rejects.toMatchObject({
      code: 'plugin_external_transcript_query_invalid',
    });
    await expect(composition.authorService.readTranscript(ref, {
      mode: 'readAfter', cursor: rawNativeCursor,
    })).rejects.toMatchObject({
      code: 'plugin_external_transcript_query_invalid',
    });
    for (const [field, value] of [
      ['limit', 0],
      ['limit', Number.NaN],
      ['limit', Number.POSITIVE_INFINITY],
      ['limit', 1.5],
      ['limit', '1'],
      ['maxBytes', 0],
      ['maxBytes', Number.NaN],
      ['maxBytes', Number.POSITIVE_INFINITY],
      ['maxBytes', 1.5],
      ['maxBytes', '1'],
    ] as const) {
      await expect(composition.authorService.list({
        [field]: value,
      } as never)).rejects.toMatchObject({
        code: 'plugin_external_list_query_invalid',
      });
    }
    for (const [field, value] of [
      ['limit', 0],
      ['limit', Number.NaN],
      ['limit', 1.5],
      ['limit', '1'],
      ['maxBytes', -1],
      ['maxBytes', Number.POSITIVE_INFINITY],
      ['maxBytes', null],
    ] as const) {
      await expect(composition.authorService.readTranscript(ref, {
        mode: 'page',
        direction: 'older',
        [field]: value,
      } as never)).rejects.toMatchObject({
        code: 'plugin_external_transcript_query_invalid',
      });
      await expect(composition.authorService.readTranscript(ref, {
        mode: 'readAfter',
        cursor: maximumReadAfterCursor,
        [field]: value,
      } as never)).rejects.toMatchObject({
        code: 'plugin_external_transcript_query_invalid',
      });
    }
    expect(effectCounts()).toEqual(noEffects);

    await expect(composition.authorService.list({
      agentId: ':plugin/v1?x=1'.padEnd(128, 'a'),
    })).rejects.toMatchObject({ code: 'plugin_external_source_unavailable' });
    await expect(composition.authorService.list({
      agentId: 'codex', sourceId: ':source/v1?x=1'.padEnd(2_000, 's'),
    })).rejects.toMatchObject({ code: 'plugin_external_source_unavailable' });
    await expect(composition.authorService.list({
      cursor: 'plugin_external_sessions_v1_:cursor/%?='.padEnd(4_096, 'c'),
    })).rejects.toMatchObject({ code: 'plugin_external_list_query_invalid' });
    await expect(composition.authorService.list({
      sourceId: 'codexHome:user:::',
    })).resolves.toMatchObject({
      items: [{
        ref: {
          agentId: 'codex',
          sourceId: 'codexHome:user:::',
          remoteSessionId: 'remote:session/%?=+#[]',
        },
      }],
    });
    await expect(composition.authorService.readTranscript(ref, {
      mode: 'page', direction: 'older', cursor: maximumPageCursor,
    })).resolves.toMatchObject({ mode: 'page' });
    await expect(composition.authorService.readTranscript(ref, {
      mode: 'readAfter', cursor: maximumReadAfterCursor,
    })).resolves.toEqual({ mode: 'readAfter', outcome: 'already_current' });
    await expect(composition.authorService.readTranscript(ref, {
      mode: 'page', direction: 'newer', cursor: hostQualifiedContinuationCursor,
    })).resolves.toMatchObject({ mode: 'page' });
    await expect(composition.authorService.readTranscript(ref, {
      mode: 'readAfter', cursor: hostQualifiedContinuationCursor,
    })).resolves.toEqual({ mode: 'readAfter', outcome: 'already_current' });
    expect(pageTranscript).toHaveBeenNthCalledWith(2, expect.objectContaining({
      cursor: hostQualifiedContinuationCursor,
    }));
    expect(readAfterTranscript).toHaveBeenNthCalledWith(2, expect.objectContaining({
      cursor: hostQualifiedContinuationCursor,
    }));
  });

  it('keeps cancellation in public options and rejects option fields before private effects', async () => {
    const listCandidates = vi.fn(async () => ({ candidates: [], nextCursor: null }));
    const pageTranscript = vi.fn(async () => ({
      items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
    }));
    const attach = vi.fn(async () => ({ sessionId: 'must-not-attach' }));
    const followTranscript = vi.fn(async () => ({
      status: 'following' as const,
      startingCursor: null,
      subscription: { dispose: vi.fn(async () => undefined) },
    }));
    const takeover = vi.fn(async () => ({
      sessionId: 'must-not-take-over',
      operationId: 'must-not-create-operation',
      revision: 0,
    }));
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates,
      pageTranscript,
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
      attach,
      followTranscript,
      contextualTakeover: { takeover },
    });
    const ref = {
      agentId: 'codex', sourceId: 'codexHome:user:::', remoteSessionId: 'remote-1',
    } as const;
    const aborted = new AbortController();
    aborted.abort();

    await expect(Reflect.apply(composition.authorService.list, composition.authorService, [
      {}, { signal: aborted.signal },
    ])).rejects.toMatchObject({ code: 'plugin_operation_aborted' });
    await expect(Reflect.apply(composition.authorService.readTranscript, composition.authorService, [
      ref, { mode: 'page', direction: 'older' }, { signal: aborted.signal },
    ])).rejects.toMatchObject({ code: 'plugin_operation_aborted' });
    await expect(composition.authorService.attach(ref, {
      source: { kind: 'codexHome', home: 'attacker-selected' },
    } as never)).rejects.toMatchObject({ code: 'plugin_external_options_invalid' });
    await expect(composition.authorService.takeover(ref, {
      targetStorageMode: 'persisted',
      idempotencyKey: 'private-options-rejection',
    }, { claim: 'caller-selected-claim' } as never)).rejects.toMatchObject({
      code: 'plugin_external_options_invalid',
    });
    await expect(composition.authorService.followTranscript(ref, {
      source: { kind: 'codexHome', home: 'attacker-selected' },
    } as never, vi.fn())).resolves.toEqual({
      status: 'unavailable',
      code: 'plugin_external_follow_options_invalid',
    });
    expect({
      listCandidates: listCandidates.mock.calls.length,
      pageTranscript: pageTranscript.mock.calls.length,
      attach: attach.mock.calls.length,
      followTranscript: followTranscript.mock.calls.length,
      takeover: takeover.mock.calls.length,
    }).toEqual({
      listCandidates: 0,
      pageTranscript: 0,
      attach: 0,
      followTranscript: 0,
      takeover: 0,
    });
  });

  it('returns typed unavailable for malformed public follow refs before private effects', async () => {
    const followTranscript = vi.fn(async () => ({
      status: 'following' as const,
      startingCursor: null,
      subscription: { dispose: vi.fn(async () => undefined) },
    }));
    const validateSource = vi.fn(async (
      { source }: Parameters<ExternalSessionProviderOps['validateSource']>[0],
    ) => ({ ok: true as const, source }));
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => true,
      resolveProviderOps: async () => ({
        validateSource,
        listCandidates: async () => ({ candidates: [], nextCursor: null }),
        pageTranscript: async () => ({
          items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
        }),
        readAfterTranscript: async () => ({ outcome: 'already_current' }),
      }),
      followTranscript,
    });
    validateSource.mockClear();

    await expect(composition.authorService.followTranscript({
      agentId: ' codex ',
      sourceId: 'codexHome:user:::',
      remoteSessionId: 'remote-1',
    } as never, {}, vi.fn())).resolves.toEqual({
      status: 'unavailable',
      code: 'plugin_external_ref_invalid',
    });

    expect(validateSource).not.toHaveBeenCalled();
    expect(followTranscript).not.toHaveBeenCalled();
  });

  it('returns typed unavailable when a public follow ref is absent from the current snapshot', async () => {
    const followTranscript = vi.fn(async () => ({
      status: 'following' as const,
      startingCursor: null,
      subscription: { dispose: vi.fn(async () => undefined) },
    }));
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => true,
      resolveProviderOps: async () => ({
        validateSource: async ({ source }) => ({ ok: true as const, source }),
        listCandidates: async () => ({ candidates: [], nextCursor: null }),
        resolveLinkIdentity: async ({ source, remoteSessionId }) => ({ source, remoteSessionId }),
        pageTranscript: async () => ({
          items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
        }),
        readAfterTranscript: async () => ({ outcome: 'already_current' }),
      }),
      followTranscript,
    });

    await expect(composition.authorService.followTranscript({
      agentId: 'codex',
      sourceId: 'codexHome:missing:::',
      remoteSessionId: 'remote-1',
    }, {}, vi.fn())).resolves.toEqual({
      status: 'unavailable',
      code: 'plugin_external_source_unavailable',
    });
    expect(followTranscript).not.toHaveBeenCalled();
  });

  it('revalidates the current public follow ref identity before host follow effects', async () => {
    const followTranscript = vi.fn(async () => ({
      status: 'following' as const,
      startingCursor: null,
      subscription: { dispose: vi.fn(async () => undefined) },
    }));
    const resolveLinkIdentity = vi.fn(async () => {
      throw new ExternalSessionProviderFailureError({
        code: 'candidate_not_found',
        message: 'stale public ref',
        operation: 'resolveLinkIdentity',
      });
    });
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => true,
      resolveProviderOps: async () => ({
        validateSource: async ({ source }) => ({ ok: true as const, source }),
        listCandidates: async () => ({ candidates: [], nextCursor: null }),
        resolveLinkIdentity,
        pageTranscript: async () => ({
          items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
        }),
        readAfterTranscript: async () => ({ outcome: 'already_current' }),
      }),
      followTranscript,
    });

    await expect(composition.authorService.followTranscript({
      agentId: 'codex',
      sourceId: 'codexHome:user:::',
      remoteSessionId: 'remote-1',
    }, {}, vi.fn())).resolves.toEqual({
      status: 'unavailable',
      code: 'plugin_external_follow_identity_unavailable',
    });
    expect(resolveLinkIdentity).toHaveBeenCalledOnce();
    expect(followTranscript).not.toHaveBeenCalled();
  });

  it('resolves a public follow through only the exact selected source when remote ids overlap', async () => {
    const dispose = vi.fn(async () => undefined);
    const resolveLinkIdentity = vi.fn(async ({
      source,
      remoteSessionId,
    }: Readonly<{
      source: Parameters<ExternalSessionProviderOps['validateSource']>[0]['source'];
      remoteSessionId: string;
    }>) => ({ source, remoteSessionId }));
    const followTranscript = vi.fn(async () => ({
      status: 'following' as const,
      startingCursor: null,
      subscription: { dispose },
    }));
    await withTemporaryActiveServerDir(async (activeServerDir) => {
      const selectedSource = await connectedCodexSource(activeServerDir, 'work');
      const composition = await createConfiguredPluginExternalSessionsAdapter({
        agents: [agent()],
        account: {
          connectedServicesV2: [{
            serviceId: 'openai-codex',
            profiles: [{
              profileId: 'work', status: 'connected', kind: 'oauth', providerEmail: null,
              providerAccountId: null, expiresAt: null, lastUsedAt: null, health: null,
            }],
            groups: [],
          }],
        },
        basis: { accountSettingsRevision: 'account:1' },
        readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
        isCurrent: () => true,
        activeServerDir,
        resolveProviderOps: async () => ({
          validateSource: async ({ source }) => ({ ok: true as const, source }),
          listCandidates: async () => ({ candidates: [], nextCursor: null }),
          resolveLinkIdentity,
          pageTranscript: async () => ({
            items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
          }),
          readAfterTranscript: async () => ({ outcome: 'already_current' }),
        }),
        followTranscript,
      });
      try {
        const result = await composition.authorService.followTranscript({
          agentId: 'codex',
          sourceId: selectedSource.sourceId,
          remoteSessionId: 'remote-shared',
        }, {}, vi.fn());

        expect(result).toMatchObject({ status: 'following', startingCursor: null });
        expect(resolveLinkIdentity).toHaveBeenCalledOnce();
        expect(resolveLinkIdentity).toHaveBeenCalledWith(expect.objectContaining({
          source: selectedSource.source,
          remoteSessionId: 'remote-shared',
        }));
        expect(followTranscript).toHaveBeenCalledOnce();
        expect(followTranscript).toHaveBeenCalledWith(expect.objectContaining({
          source: selectedSource.source,
          ref: {
            agentId: 'codex',
            sourceId: selectedSource.sourceId,
            remoteSessionId: 'remote-shared',
          },
        }));
        if (result.status === 'following') await result.subscription.dispose();
        expect(dispose).toHaveBeenCalledOnce();
      } finally {
        composition.dispose();
      }
    });
  });

  it('closes explicit public follow demand without a disposed-event delivery exception', async () => {
    let privateListener!: (event: HostExternalTranscriptFollowEvent) => Promise<void> | void;
    const dispose = vi.fn(async () => undefined);
    const followTranscript = vi.fn(async (input: Readonly<{
      listener(event: HostExternalTranscriptFollowEvent): void | Promise<void>;
    }>) => {
      privateListener = input.listener;
      return {
        status: 'following' as const,
        startingCursor: 'cursor-0',
        subscription: { dispose },
      };
    });
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => true,
      resolveProviderOps: async () => ({
        validateSource: async ({ source }) => ({ ok: true as const, source }),
        listCandidates: async () => ({ candidates: [], nextCursor: null }),
        resolveLinkIdentity: resolveExactLinkIdentity,
        pageTranscript: async () => ({
          items: [], nextCursor: null, tailCursor: 'cursor-0', hasMore: false, truncated: false,
        }),
        readAfterTranscript: async () => ({ outcome: 'already_current' as const }),
      }),
      followTranscript,
    });
    const listener = vi.fn(async () => undefined);
    const result = await composition.authorService.followTranscript({
      agentId: 'codex', sourceId: 'codexHome:user:::', remoteSessionId: 'remote-1',
    }, {}, listener);
    expect(result.status).toBe('following');
    if (result.status !== 'following') throw new Error('expected author follow');

    await result.subscription.dispose();
    await result.subscription.dispose();

    expect(dispose).toHaveBeenCalledOnce();
    expect(listener).not.toHaveBeenCalled();
    await expect(privateListener({
      kind: 'data', items: [], fromCursor: 'cursor-0', nextCursor: 'cursor-1',
    })).rejects.toThrow('plugin_external_follow_listener_failed');
    await expect(privateListener({
      kind: 'resyncRequired', reason: 'cursorDiscontinuity', cursor: 'cursor-0',
    })).rejects.toThrow('plugin_external_follow_listener_failed');
    await expect(privateListener({
      kind: 'terminated', reason: 'providerFailure', cursor: 'cursor-0',
    })).rejects.toThrow('plugin_external_follow_listener_failed');
    await expect(privateListener({
      kind: 'terminated', reason: 'disposed', cursor: 'cursor-0',
    })).rejects.toThrow('plugin_external_follow_listener_failed');
    expect(listener).not.toHaveBeenCalled();
  });

  it('strictly projects author follow acquisition results without private fields', async () => {
    const followTranscript = vi.fn(async () => ({
      status: 'unavailable' as const,
      code: 'plugin_external_follow_unavailable',
      source: { kind: 'codexHome', home: 'private-home' },
      path: '/private/transcript.jsonl',
      operation: { operationId: 'private-operation' },
    }));
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({ candidates: [], nextCursor: null }),
      resolveLinkIdentity: resolveExactLinkIdentity,
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
      followTranscript: followTranscript as never,
    });

    await expect(composition.authorService.followTranscript({
      agentId: 'codex', sourceId: 'codexHome:user:::', remoteSessionId: 'remote-1',
    }, {}, vi.fn())).resolves.toEqual({
      status: 'unavailable',
      code: 'plugin_external_follow_unavailable',
    });

    const invalidDispose = vi.fn(async () => undefined);
    const invalid = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
      followTranscript: (async () => ({
        status: 'following' as const,
        startingCursor: ' invalid-cursor ',
        subscription: { dispose: invalidDispose },
      })) as never,
    });
    await expect(invalid.authorService.followTranscript({
      agentId: 'codex', sourceId: 'codexHome:user:::', remoteSessionId: 'remote-1',
    }, {}, vi.fn())).resolves.toEqual({
      status: 'unavailable',
      code: 'plugin_external_follow_result_invalid',
    });
    expect(invalidDispose).toHaveBeenCalledOnce();
  });

  it('terminates author follow on listener rejection without cursor advance or late delivery', async () => {
    let privateListener!: (event: HostExternalTranscriptFollowEvent) => Promise<void> | void;
    let acceptedCursor = 'cursor-0';
    const dispose = vi.fn(async () => undefined);
    const followTranscript = vi.fn(async (input: Readonly<{
      listener(event: HostExternalTranscriptFollowEvent): void | Promise<void>;
    }>) => {
      privateListener = input.listener;
      return {
        status: 'following' as const,
        startingCursor: acceptedCursor,
        subscription: { dispose },
      };
    });
    const listener = vi.fn(async () => {
      throw new Error('author-listener-rejected');
    });
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({ candidates: [], nextCursor: null }),
      resolveLinkIdentity: resolveExactLinkIdentity,
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: acceptedCursor, hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
      followTranscript,
    });
    const ref = {
      agentId: 'codex', sourceId: 'codexHome:user:::', remoteSessionId: 'remote-1',
    } as const;
    await expect(composition.authorService.followTranscript(
      ref,
      { cursor: ' cursor-0 ' },
      listener,
    )).resolves.toEqual({
      status: 'unavailable',
      code: 'plugin_external_cursor_invalid',
    });
    expect(followTranscript).not.toHaveBeenCalled();
    const result = await composition.authorService.followTranscript(ref, {}, listener);
    expect(result.status).toBe('following');
    const deliver = async (nextCursor: string) => {
      await privateListener!({
        kind: 'data', items: [], fromCursor: acceptedCursor, nextCursor,
      });
      acceptedCursor = nextCursor;
    };

    await expect(deliver('cursor-1')).rejects.toThrow('author-listener-rejected');
    expect(acceptedCursor).toBe('cursor-0');
    expect(dispose).toHaveBeenCalledOnce();
    await expect(deliver('cursor-2')).rejects.toThrow('plugin_external_follow_listener_failed');
    expect(listener).toHaveBeenCalledOnce();
    expect(acceptedCursor).toBe('cursor-0');
  });

  it('serializes author listener delivery when the composition producer invokes concurrently', async () => {
    let privateListener!: (event: HostExternalTranscriptFollowEvent) => Promise<void> | void;
    const dispose = vi.fn(async () => undefined);
    const followTranscript = vi.fn(async (input: Readonly<{
      listener(event: HostExternalTranscriptFollowEvent): void | Promise<void>;
    }>) => {
      privateListener = input.listener;
      return {
        status: 'following' as const,
        startingCursor: 'cursor-0',
        subscription: { dispose },
      };
    });
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({ candidates: [], nextCursor: null }),
      resolveLinkIdentity: resolveExactLinkIdentity,
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: 'cursor-0', hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    let releaseFirst!: () => void;
    const firstPending = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let inFlight = 0;
    let maximumInFlight = 0;
    const deliveryOrder: string[] = [];
    const listener = vi.fn(async (event: HostExternalTranscriptFollowEvent) => {
      if (event.kind !== 'data') return;
      inFlight += 1;
      maximumInFlight = Math.max(maximumInFlight, inFlight);
      deliveryOrder.push(`start:${event.nextCursor}`);
      if (event.nextCursor === 'cursor-1') await firstPending;
      deliveryOrder.push(`end:${event.nextCursor}`);
      inFlight -= 1;
    });
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
      followTranscript,
    });
    const result = await composition.authorService.followTranscript({
      agentId: 'codex', sourceId: 'codexHome:user:::', remoteSessionId: 'remote-1',
    }, {}, listener);
    expect(result.status).toBe('following');

    const first = Promise.resolve(privateListener({
      kind: 'data', items: [], fromCursor: 'cursor-0', nextCursor: 'cursor-1',
    }));
    await vi.waitFor(() => expect(listener).toHaveBeenCalledOnce());
    const second = Promise.resolve(privateListener({
      kind: 'data', items: [], fromCursor: 'cursor-1', nextCursor: 'cursor-2',
    }));
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1));

    expect(maximumInFlight).toBe(1);
    expect(deliveryOrder).toEqual(['start:cursor-1']);
    releaseFirst();
    await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
    expect(maximumInFlight).toBe(1);
    expect(deliveryOrder).toEqual([
      'start:cursor-1',
      'end:cursor-1',
      'start:cursor-2',
      'end:cursor-2',
    ]);
    if (result.status === 'following') await result.subscription.dispose();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('strict-validates and byte-bounds projected author events before listener delivery', async () => {
    let privateListener!: (event: HostExternalTranscriptFollowEvent) => Promise<void> | void;
    const dispose = vi.fn(async () => undefined);
    const followTranscript = vi.fn(async (input: Readonly<{
      listener(event: HostExternalTranscriptFollowEvent): void | Promise<void>;
    }>) => {
      privateListener = input.listener;
      return {
        status: 'following' as const,
        startingCursor: 'cursor-0',
        subscription: { dispose },
      };
    });
    const listener = vi.fn(async () => undefined);
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({ candidates: [], nextCursor: null }),
      resolveLinkIdentity: resolveExactLinkIdentity,
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: 'cursor-0', hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
      followTranscript,
    });
    await composition.authorService.followTranscript({
      agentId: 'codex', sourceId: 'codexHome:user:::', remoteSessionId: 'remote-1',
    }, {}, listener);

    await expect(privateListener({
      kind: 'data', items: [], fromCursor: 'cursor-0', nextCursor: ' cursor-1 ',
    })).rejects.toMatchObject({ code: 'plugin_external_follow_event_invalid' });
    expect(listener).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledOnce();

    const second = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
      followTranscript,
    });
    await second.authorService.followTranscript({
      agentId: 'codex', sourceId: 'codexHome:user:::', remoteSessionId: 'remote-1',
    }, {}, listener);
    await expect(privateListener({
      kind: 'data',
      items: Array.from({ length: 9_000 }, (_, index) => ({
        id: `item-${index}`,
        kind: 'agent' as const,
        data: { text: 'x'.repeat(100) },
      })),
      fromCursor: 'cursor-0',
      nextCursor: 'cursor-1',
    })).rejects.toMatchObject({ code: 'plugin_external_follow_event_too_large' });
    expect(listener).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledTimes(2);
  });

  it('admits bounded host-qualified author follow cursors through acquisition and events', async () => {
    let privateListener!: (event: HostExternalTranscriptFollowEvent) => Promise<void> | void;
    const followTranscript = vi.fn(async (input: Readonly<{
      options: Readonly<{ cursor?: string }>;
      listener(event: HostExternalTranscriptFollowEvent): void | Promise<void>;
    }>) => {
      privateListener = input.listener;
      return {
        status: 'following' as const,
        startingCursor: input.options.cursor ?? null,
        subscription: { dispose: vi.fn(async () => undefined) },
      };
    });
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({ candidates: [], nextCursor: null }),
      resolveLinkIdentity: resolveExactLinkIdentity,
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
      followTranscript,
    });
    const ref = {
      agentId: 'codex', sourceId: 'codexHome:user:::', remoteSessionId: 'remote-1',
    } as const;
    // Closing a retired/unknown continuation is idempotent, regardless of its length.
    await expect(composition.authorService.closeList('q'.repeat(4_097))).resolves.toBeUndefined();
    const qualifiedPrefix = 'happier_external_cursor_v1:';
    const maximumQualifiedCursor = `${qualifiedPrefix}${'q'.repeat(4_096 - qualifiedPrefix.length)}`;
    const listener = vi.fn(async () => undefined);

    await expect(composition.authorService.readTranscript(
      ref,
      { mode: 'page', direction: 'older', cursor: 'released-native-cursor' },
      {},
    )).rejects.toMatchObject({ code: 'plugin_external_transcript_query_invalid' });
    await expect(composition.authorService.readTranscript(
      ref,
      { mode: 'readAfter', cursor: 'released-native-cursor' },
      {},
    )).rejects.toMatchObject({ code: 'plugin_external_transcript_query_invalid' });
    await expect(composition.authorService.followTranscript(
      ref,
      { cursor: 'released-native-cursor' },
      listener,
    )).resolves.toEqual({
      status: 'unavailable',
      code: 'plugin_external_cursor_invalid',
    });
    expect(followTranscript).not.toHaveBeenCalled();

    await expect(composition.authorService.followTranscript(
      ref,
      { cursor: maximumQualifiedCursor },
      listener,
    )).resolves.toMatchObject({ status: 'following', startingCursor: maximumQualifiedCursor });
    await privateListener({
      kind: 'data', items: [], fromCursor: maximumQualifiedCursor, nextCursor: maximumQualifiedCursor,
    });
    expect(listener).toHaveBeenCalledOnce();
    await privateListener({
      kind: 'data',
      items: Array.from({ length: 1_001 }, (_, index) => ({
        id: `item-${index}`,
        kind: 'agent' as const,
        data: { type: 'text', text: 'x' },
      })),
      fromCursor: maximumQualifiedCursor,
      nextCursor: maximumQualifiedCursor,
    });
    expect(listener).toHaveBeenCalledTimes(2);
    await expect(privateListener({
      kind: 'data',
      items: [],
      fromCursor: maximumQualifiedCursor,
      nextCursor: `${maximumQualifiedCursor}q`,
    })).rejects.toMatchObject({ code: 'plugin_external_follow_event_invalid' });
    await expect(composition.authorService.followTranscript(
      ref,
      { cursor: `${maximumQualifiedCursor}q` },
      listener,
    )).resolves.toEqual({ status: 'unavailable', code: 'plugin_external_cursor_invalid' });
    expect(followTranscript).toHaveBeenCalledOnce();
  });

  it('keeps a held acknowledgement pending until cancellation and joins physical cleanup', async () => {
    vi.useFakeTimers();
    try {
      let privateListener!: (event: HostExternalTranscriptFollowEvent) => Promise<void> | void;
      let finishCleanup!: () => void;
      const dispose = vi.fn(() => new Promise<void>((resolve) => { finishCleanup = resolve; }));
      const followTranscript = vi.fn(async (input: Readonly<{
        listener(event: HostExternalTranscriptFollowEvent): void | Promise<void>;
      }>) => {
        privateListener = input.listener;
        return {
          status: 'following' as const,
          startingCursor: 'cursor-0',
          subscription: { dispose },
        };
      });
      const ops: ExternalSessionProviderOps = {
        validateSource: async ({ source }) => ({ ok: true, source }),
        listCandidates: async () => ({ candidates: [], nextCursor: null }),
        resolveLinkIdentity: resolveExactLinkIdentity,
        pageTranscript: async () => ({
          items: [], nextCursor: null, tailCursor: 'cursor-0', hasMore: false, truncated: false,
        }),
        readAfterTranscript: async () => ({ outcome: 'already_current' }),
      };
      const composition = await createConfiguredPluginExternalSessionsAdapter({
        agents: [agent()],
        account: { connectedServicesV2: [] },
        basis: { accountSettingsRevision: 'account:1' },
        readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
        isCurrent: () => true,
        resolveProviderOps: async () => ops,
        followTranscript,
      });
      const cancellation = new AbortController();
      const result = await composition.authorService.followTranscript({
        agentId: 'codex', sourceId: 'codexHome:user:::', remoteSessionId: 'remote-1',
      }, { signal: cancellation.signal }, async () => await new Promise<void>(() => undefined));
      expect(result.status).toBe('following');
      const delivery = Promise.resolve(privateListener({
        kind: 'data', items: [], fromCursor: 'cursor-0', nextCursor: 'cursor-1',
      }));

      const deliveryAssertion = expect(delivery).rejects.toThrow('plugin_operation_aborted');
      await vi.advanceTimersByTimeAsync(12_000);
      expect(dispose).not.toHaveBeenCalled();
      cancellation.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(dispose).toHaveBeenCalledOnce();
      await deliveryAssertion;
      if (result.status !== 'following') throw new Error('expected follow');
      const disposal = result.subscription.dispose();
      let settled = false;
      void Promise.resolve(disposal).finally(() => { settled = true; }).catch(() => undefined);
      await vi.advanceTimersByTimeAsync(6_001);
      expect(settled).toBe(false);
      finishCleanup();
      await disposal;
      await expect(privateListener({
        kind: 'data', items: [], fromCursor: 'cursor-0', nextCursor: 'cursor-2',
      })).rejects.toThrow('plugin_external_follow_listener_failed');
      expect(dispose).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps delivery ordered while a slow author acknowledgement settles', async () => {
    vi.useFakeTimers();
    try {
      let privateListener!: (event: HostExternalTranscriptFollowEvent) => Promise<void> | void;
      const dispose = vi.fn(async () => undefined);
      const followTranscript = vi.fn(async (input: Readonly<{
        listener(event: HostExternalTranscriptFollowEvent): void | Promise<void>;
      }>) => {
        privateListener = input.listener;
        return {
          status: 'following' as const,
          startingCursor: 'cursor-0',
          subscription: { dispose },
        };
      });
      const ops: ExternalSessionProviderOps = {
        validateSource: async ({ source }) => ({ ok: true, source }),
        listCandidates: async () => ({ candidates: [], nextCursor: null }),
        resolveLinkIdentity: resolveExactLinkIdentity,
        pageTranscript: async () => ({
          items: [], nextCursor: null, tailCursor: 'cursor-0', hasMore: false, truncated: false,
        }),
        readAfterTranscript: async () => ({ outcome: 'already_current' }),
      };
      const composition = await createConfiguredPluginExternalSessionsAdapter({
        agents: [agent()],
        account: { connectedServicesV2: [] },
        basis: { accountSettingsRevision: 'account:1' },
        readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
        isCurrent: () => true,
        resolveProviderOps: async () => ops,
        followTranscript,
      });
      const runnerAuthorListener = vi.fn(async (_event: unknown) => await new Promise<void>((resolve) => {
        setTimeout(resolve, 6_001);
      }));
      const publishToRunner = vi.fn(async (event: unknown) => {
        await runnerAuthorListener(event);
        await new Promise<void>((resolve) => { setTimeout(resolve, 2); });
      });
      const result = await composition.authorService.followTranscript({
        agentId: 'codex', sourceId: 'codexHome:user:::', remoteSessionId: 'remote-1',
      }, {}, publishToRunner);
      expect(result.status).toBe('following');
      const delivery = Promise.resolve(privateListener({
        kind: 'data', items: [], fromCursor: 'cursor-0', nextCursor: 'cursor-1',
      }));

      await vi.advanceTimersByTimeAsync(6_001);
      expect(runnerAuthorListener).toHaveBeenCalledOnce();
      expect(dispose).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(2);
      await expect(delivery).resolves.toBeUndefined();
      expect(publishToRunner).toHaveBeenCalledOnce();
      expect(dispose).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('never reports unsettled or failed follow cleanup as disposal and keeps the exact handle retryable', async () => {
    vi.useFakeTimers();
    try {
      let privateListener!: (event: HostExternalTranscriptFollowEvent) => Promise<void> | void;
      let failFirstCleanup!: (error: unknown) => void;
      let cleanupAttempts = 0;
      const dispose = vi.fn(() => {
        cleanupAttempts += 1;
        if (cleanupAttempts === 1) {
          return new Promise<void>((_, reject) => {
            failFirstCleanup = reject;
          });
        }
        return Promise.resolve();
      });
      const followTranscript = vi.fn(async (input: Readonly<{
        listener(event: HostExternalTranscriptFollowEvent): void | Promise<void>;
      }>) => {
        privateListener = input.listener;
        return {
          status: 'following' as const,
          startingCursor: 'cursor-0',
          subscription: { dispose },
        };
      });
      const ops: ExternalSessionProviderOps = {
        validateSource: async ({ source }) => ({ ok: true, source }),
        listCandidates: async () => ({ candidates: [], nextCursor: null }),
        resolveLinkIdentity: resolveExactLinkIdentity,
        pageTranscript: async () => ({
          items: [], nextCursor: null, tailCursor: 'cursor-0', hasMore: false, truncated: false,
        }),
        readAfterTranscript: async () => ({ outcome: 'already_current' }),
      };
      const composition = await createConfiguredPluginExternalSessionsAdapter({
        agents: [agent()],
        account: { connectedServicesV2: [] },
        basis: { accountSettingsRevision: 'account:1' },
        readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
        isCurrent: () => true,
        resolveProviderOps: async () => ops,
        followTranscript,
      });
      const result = await composition.authorService.followTranscript({
        agentId: 'codex', sourceId: 'codexHome:user:::', remoteSessionId: 'remote-1',
      }, {}, vi.fn(async () => undefined));
      if (result.status !== 'following') throw new Error('expected follow');

      const first = Promise.resolve(result.subscription.dispose());
      const firstSettled = first.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(6_001);
      let settled = false;
      void firstSettled.finally(() => { settled = true; });
      await Promise.resolve();
      expect(settled).toBe(false);

      // The follow is still terminal for delivery even though its cleanup hung.
      await expect(privateListener({
        kind: 'data', items: [], fromCursor: 'cursor-0', nextCursor: 'cursor-1',
      })).rejects.toThrow('plugin_external_follow_listener_failed');

      // A retry joins the invocation the provider is still running instead of
      // disposing the same subscription a second time.
      const second = Promise.resolve(result.subscription.dispose());
      const secondSettled = second.catch(() => undefined);
      await Promise.resolve();
      expect(dispose).toHaveBeenCalledOnce();

      // The failure that arrives after the ceiling is surfaced, not swallowed.
      failFirstCleanup(new Error('provider cleanup rejected'));
      await expect(first).rejects.toThrow('provider cleanup rejected');
      await expect(second).rejects.toThrow('provider cleanup rejected');
      await secondSettled;

      // Custody is retained: the next explicit disposal retries the exact handle.
      await expect(result.subscription.dispose()).resolves.toBeUndefined();
      expect(dispose).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('fences a pending author listener immediately when its configured generation retires', async () => {
    let privateListener!: (event: HostExternalTranscriptFollowEvent) => Promise<void> | void;
    let acceptedCursor = 'cursor-0';
    let settleListener!: () => void;
    const listenerSettlement = new Promise<void>((resolve) => {
      settleListener = resolve;
    });
    const dispose = vi.fn(async () => undefined);
    const followTranscript = vi.fn(async (input: Readonly<{
      listener(event: HostExternalTranscriptFollowEvent): void | Promise<void>;
    }>) => {
      privateListener = input.listener;
      return {
        status: 'following' as const,
        startingCursor: acceptedCursor,
        subscription: { dispose },
      };
    });
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({ candidates: [], nextCursor: null }),
      resolveLinkIdentity: resolveExactLinkIdentity,
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: acceptedCursor, hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
      followTranscript,
    });
    const listener = vi.fn(async () => await listenerSettlement);
    const result = await composition.authorService.followTranscript({
      agentId: 'codex', sourceId: 'codexHome:user:::', remoteSessionId: 'remote-1',
    }, {}, listener);
    expect(result.status).toBe('following');
    const deliver = async (nextCursor: string) => {
      await privateListener({
        kind: 'data', items: [], fromCursor: acceptedCursor, nextCursor,
      });
      acceptedCursor = nextCursor;
    };
    const pendingDelivery = deliver('cursor-1');
    await Promise.resolve();
    expect(listener).toHaveBeenCalledOnce();

    const retirementStartedAt = Date.now();
    composition.dispose();
    const settlement = await pendingDelivery.then(
      () => new Error('pending author delivery unexpectedly succeeded'),
      (error: unknown) => error,
    );
    const retirementSettlementMs = Date.now() - retirementStartedAt;
    settleListener();

    expect(retirementSettlementMs).toBeLessThan(1_000);
    expect(settlement).toMatchObject({ message: 'plugin_operation_aborted' });
    expect(dispose).toHaveBeenCalledOnce();
    expect(acceptedCursor).toBe('cursor-0');

    await expect(deliver('cursor-2')).rejects.toThrow('plugin_external_follow_listener_failed');
    expect(listener).toHaveBeenCalledOnce();
    expect(acceptedCursor).toBe('cursor-0');
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('releases an idle author follow on caller abort and fences every late event', async () => {
    let privateListener!: (event: HostExternalTranscriptFollowEvent) => Promise<void> | void;
    const dispose = vi.fn(async () => undefined);
    const followTranscript = vi.fn(async (input: Readonly<{
      listener(event: HostExternalTranscriptFollowEvent): void | Promise<void>;
    }>) => {
      privateListener = input.listener;
      return {
        status: 'following' as const,
        startingCursor: 'cursor-0',
        subscription: { dispose },
      };
    });
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({ candidates: [], nextCursor: null }),
      resolveLinkIdentity: resolveExactLinkIdentity,
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: 'cursor-0', hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
      followTranscript,
    });
    const caller = new AbortController();
    const listener = vi.fn(async () => undefined);
    const result = await composition.authorService.followTranscript({
      agentId: 'codex', sourceId: 'codexHome:user:::', remoteSessionId: 'remote-1',
    }, { signal: caller.signal }, listener);
    expect(result.status).toBe('following');

    caller.abort();
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
    await expect(privateListener({
      kind: 'data', items: [], fromCursor: 'cursor-0', nextCursor: 'cursor-1',
    })).rejects.toThrow('plugin_external_follow_listener_failed');
    expect(listener).not.toHaveBeenCalled();
    if (result.status === 'following') await result.subscription.dispose();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('releases and fences an author follow when its current source retires before a late event', async () => {
    let current = true;
    let privateListener!: (event: HostExternalTranscriptFollowEvent) => Promise<void> | void;
    const dispose = vi.fn(async () => undefined);
    const followTranscript = vi.fn(async (input: Readonly<{
      listener(event: HostExternalTranscriptFollowEvent): void | Promise<void>;
    }>) => {
      privateListener = input.listener;
      return {
        status: 'following' as const,
        startingCursor: 'cursor-0',
        subscription: { dispose },
      };
    });
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({ candidates: [], nextCursor: null }),
      resolveLinkIdentity: resolveExactLinkIdentity,
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: 'cursor-0', hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => current,
      resolveProviderOps: async () => ops,
      followTranscript,
    });
    const listener = vi.fn(async () => undefined);
    const result = await composition.authorService.followTranscript({
      agentId: 'codex', sourceId: 'codexHome:user:::', remoteSessionId: 'remote-1',
    }, {}, listener);
    expect(result.status).toBe('following');

    current = false;
    await expect(privateListener({
      kind: 'data', items: [], fromCursor: 'cursor-0', nextCursor: 'cursor-1',
    })).rejects.toThrow('plugin_external_follow_listener_failed');
    expect(listener).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('releases an author follow on asynchronous connection failure and fences every late event', async () => {
    let privateListener!: (event: HostExternalTranscriptFollowEvent) => Promise<void> | void;
    let failConnection!: (error: Error) => void;
    const connectionFailure = new Promise<Error>((resolve) => {
      failConnection = resolve;
    });
    const dispose = vi.fn(async () => undefined);
    const followTranscript = vi.fn(async (input: Readonly<{
      listener(event: HostExternalTranscriptFollowEvent): void | Promise<void>;
    }>) => {
      privateListener = input.listener;
      return {
        status: 'following' as const,
        startingCursor: 'cursor-0',
        subscription: { dispose },
        failure: connectionFailure,
      };
    });
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({ candidates: [], nextCursor: null }),
      resolveLinkIdentity: resolveExactLinkIdentity,
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: 'cursor-0', hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const composition = await createConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      account: { connectedServicesV2: [] },
      basis: { accountSettingsRevision: 'account:1' },
      readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
      followTranscript,
    });
    const listener = vi.fn(async () => undefined);
    const result = await composition.authorService.followTranscript({
      agentId: 'codex', sourceId: 'codexHome:user:::', remoteSessionId: 'remote-1',
    }, {}, listener);
    expect(result.status).toBe('following');

    failConnection(new Error('connection-closed'));
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
    await expect(privateListener({
      kind: 'data', items: [], fromCursor: 'cursor-0', nextCursor: 'cursor-1',
    })).rejects.toThrow('plugin_external_follow_listener_failed');
    expect(listener).not.toHaveBeenCalled();
    if (result.status === 'following') await result.subscription.dispose();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('reconciles cold candidate indexes against the newly admitted sources after a daemon restart', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-removed-source-candidate-index-'));
    const connectedAccount: ConfiguredExternalSessionSourceAccountProjection = {
      connectedServicesV2: [{
        serviceId: 'openai-codex',
        profiles: [{
          profileId: 'work', status: 'connected', kind: 'oauth', providerEmail: null,
          providerAccountId: null, expiresAt: null, lastUsedAt: null, health: null,
        }],
        groups: [],
      }],
    };
    try {
      let revision = 'settings:1';
      let account: ConfiguredExternalSessionSourceAccountProjection = { connectedServicesV2: [] };
      let holdWorkQuery = false;
      let workQueryStarted = deferred<void>();
      let releaseWorkQuery = deferred<void>();
      let agentCalls = 0;
      const listCandidates = vi.fn<ExternalSessionProviderOps['listCandidates']>(async ({ source }) => {
        const slot = (source as { connectedServiceProfileId?: string }).connectedServiceProfileId ?? 'user';
        if (holdWorkQuery && slot === 'work') {
          holdWorkQuery = false;
          workQueryStarted.resolve();
          await releaseWorkQuery.promise;
        }
        // A fresh checkpoint on every call, so each served page attempts a
        // checkpoint-store write for its source.
        agentCalls += 1;
        return {
          candidates: [
            { remoteSessionId: `${slot}-newest`, title: 'Private title', updatedAtMs: 2, candidateIndexState: { v: 1, call: agentCalls } },
            { remoteSessionId: `${slot}-oldest`, title: 'Private title', updatedAtMs: 1, candidateIndexState: { v: 1, call: agentCalls } },
          ],
          nextCursor: null,
        };
      });
      const ops: ExternalSessionProviderOps = {
        validateSource: async ({ source }) => ({ ok: true, source }),
        listCandidates,
        resolveLinkIdentity: async ({ source, remoteSessionId }) => ({ source, remoteSessionId }),
        pageTranscript: async () => ({
          items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
        }),
        readAfterTranscript: async () => ({ outcome: 'already_current' }),
      };
      const createLifecycle = async () => await createLiveConfiguredPluginExternalSessionsAdapter({
        agents: [agent()],
        readAccount: async () => account,
        readAccountRevision: () => revision,
        subscribeAccountRevision: () => () => {},
        isCurrent: () => true,
        activeServerDir,
        resolveProviderOps: async () => ops,
      });
      const firstLifecycle = await createLifecycle();
      let retainedSourceIndexes: string[] = [];
      try {
        expect(firstLifecycle.candidateIndexIdentities).toHaveLength(1);
        const userPage = await firstLifecycle.authorService.list({ sourceId: 'codexHome:user:::' });
        expect(userPage).toMatchObject({
          items: [{ ref: { remoteSessionId: 'user-newest' } }, { ref: { remoteSessionId: 'user-oldest' } }],
        });
        retainedSourceIndexes = await listCandidateIndexFiles(activeServerDir);
        expect(retainedSourceIndexes).toHaveLength(1);
      } finally {
        firstLifecycle.dispose();
      }

      // This new daemon process admits the retained user source plus a newly
      // connected work source. An aggregate B1 list call attempts each source
      // head once; it keeps the user checkpoint store and starts one for work.
      account = connectedAccount;
      revision = 'settings:2';
      const expandedLifecycle = await createLifecycle();
      try {
        expect(expandedLifecycle.candidateIndexIdentities).toHaveLength(2);
        const complete = await expandedLifecycle.authorService.list();
        expect(complete.items.map((candidate) => candidate.ref.remoteSessionId).sort()).toEqual([
          'user-newest', 'user-oldest', 'work-newest', 'work-oldest',
        ].sort());
        expect(await listCandidateIndexFiles(activeServerDir)).toHaveLength(2);
      } finally {
        expandedLifecycle.dispose();
      }

      // A third process no longer admits work. Rebuild reconciliation discovers
      // and removes that cold on-disk store while retaining the user store.
      account = { connectedServicesV2: [] };
      revision = 'settings:3';
      const restartedLifecycle = await createLifecycle();
      try {
        expect(restartedLifecycle.candidateIndexIdentities).toHaveLength(1);
        expect(await listCandidateIndexFiles(activeServerDir)).toEqual(retainedSourceIndexes);
        await expect(restartedLifecycle.authorService.list({ sourceId: 'codexHome:user:::' })).resolves.toMatchObject({
          items: [{ ref: { remoteSessionId: 'user-newest' } }, { ref: { remoteSessionId: 'user-oldest' } }],
        });
      } finally {
        restartedLifecycle.dispose();
      }

      // The live source-set owner also retires a genuinely removed source
      // while its already-admitted native query is still settling.
      account = connectedAccount;
      revision = 'settings:4';
      const liveRemoval = await createLifecycle();
      try {
        const workSourceId = (await connectedCodexSource(activeServerDir, 'work')).sourceId;
        holdWorkQuery = true;
        const admittedQuery = liveRemoval.authorService.list({ sourceId: workSourceId });
        await workQueryStarted.promise;
        account = { connectedServicesV2: [] };
        revision = 'settings:5';
        await liveRemoval.authorService.capabilities();
        await vi.waitFor(() => expect(liveRemoval.candidateIndexIdentities).toHaveLength(1));
        releaseWorkQuery.resolve();
        // The admitted query still settles, but it does not recreate the
        // checkpoint store of the source the live owner already retired.
        await expect(admittedQuery).resolves.toMatchObject({
          items: [{ ref: { remoteSessionId: 'work-newest' } }, { ref: { remoteSessionId: 'work-oldest' } }],
        });
        await delay(50);
        expect(await listCandidateIndexFiles(activeServerDir)).toEqual(retainedSourceIndexes);
        await expect(liveRemoval.authorService.list({ sourceId: workSourceId }))
          .rejects.toMatchObject({ code: 'plugin_external_source_unavailable' });

        // Replacing a composition while retaining the same exact source is
        // different: its admitted query may still record the shared store.
        account = connectedAccount;
        revision = 'settings:6';
        await liveRemoval.authorService.capabilities();
        await vi.waitFor(() => expect(liveRemoval.candidateIndexIdentities).toHaveLength(2));
        workQueryStarted = deferred<void>();
        releaseWorkQuery = deferred<void>();
        holdWorkQuery = true;
        const retainedQuery = liveRemoval.authorService.list({ sourceId: workSourceId });
        await workQueryStarted.promise;
        revision = 'settings:7';
        await liveRemoval.authorService.capabilities();
        await vi.waitFor(() => expect(liveRemoval.candidateIndexIdentities).toHaveLength(2));
        releaseWorkQuery.resolve();
        await expect(retainedQuery).resolves.toMatchObject({
          items: [{ ref: { remoteSessionId: 'work-newest' } }, { ref: { remoteSessionId: 'work-oldest' } }],
        });
        await vi.waitFor(async () => {
          expect(await listCandidateIndexFiles(activeServerDir)).toHaveLength(2);
        });
      } finally {
        releaseWorkQuery.resolve();
        liveRemoval.dispose();
      }
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('finishes admitted source reads and publishes a new immutable snapshot after Account revision changes', async () => {
    let revision = 'settings:1';
    const notifyRevision: {
      current: ((next: string) => void) | null;
    } = { current: null };
    let resolveSecondRead!: (account: ConfiguredExternalSessionSourceAccountProjection) => void;
    const secondRead = new Promise<ConfiguredExternalSessionSourceAccountProjection>((resolve) => {
      resolveSecondRead = resolve;
    });
    const accounts: ConfiguredExternalSessionSourceAccountProjection[] = [
      { connectedServicesV2: [] },
    ];
    const readAccount = vi.fn(async () => accounts.shift() ?? await secondRead);
    let releaseList!: () => void;
    const delayedList = new Promise<void>((resolve) => {
      releaseList = resolve;
    });
    const listCandidates = vi.fn<ExternalSessionProviderOps['listCandidates']>(async ({ source }) => {
      if ((source as { connectedServiceProfileId?: string }).connectedServiceProfileId !== 'work') {
        await delayedList;
      }
      return {
        candidates: [{
          remoteSessionId: (source as { connectedServiceProfileId?: string }).connectedServiceProfileId ?? 'default',
          updatedAtMs: 1,
        }],
        nextCursor: null,
      };
    });
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates,
      pageTranscript: async () => ({ items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    await withTemporaryActiveServerDir(async (activeServerDir) => {
      const workSource = await connectedCodexSource(activeServerDir, 'work');
      const lifecycle = await createLiveConfiguredPluginExternalSessionsAdapter({
        agents: [agent()],
        activeServerDir,
        readAccount,
        readAccountRevision: () => revision,
        subscribeAccountRevision: (listener) => {
          notifyRevision.current = listener;
          return () => {
            notifyRevision.current = null;
          };
        },
        isCurrent: () => true,
        resolveProviderOps: async () => ops,
      });

      try {
        const staleList = lifecycle.authorService.list();
        revision = 'settings:2';
        notifyRevision.current?.(revision);
        expect((await lifecycle.authorService.capabilities()).list).toEqual({
          status: 'unavailable',
          code: 'plugin_external_sources_reconfiguring',
        });
        releaseList();
        await expect(staleList).resolves.toMatchObject({
          items: [{ ref: { remoteSessionId: 'default' } }],
          nextCursor: null,
        });

        resolveSecondRead({
          connectedServicesV2: [{
            serviceId: 'openai-codex',
            profiles: [{
              profileId: 'work', status: 'connected', kind: 'oauth', providerEmail: null,
              providerAccountId: null, expiresAt: null, lastUsedAt: null, health: null,
            }],
            groups: [],
          }],
        });
        await vi.waitFor(async () => {
          expect((await lifecycle.authorService.capabilities()).list).toEqual({ status: 'available' });
        });
        const current = await lifecycle.authorService.list({ sourceId: workSource.sourceId });
        expect(current.items[0]?.ref.remoteSessionId).toBe('work');
        expect(Object.isFrozen(current.items[0]?.ref)).toBe(true);

        lifecycle.dispose();
        expect((await lifecycle.authorService.capabilities()).list).toEqual({
          status: 'unavailable',
          code: 'plugin_generation_retired',
        });
      } finally {
        lifecycle.dispose();
      }
    });
  });

  it.each(['author', 'persisted'] as const)('binds %s takeover source admission to one Account before awaits and selects the next Account only on a new request', async (path) => {
    let revision = 'account-a';
    let scopeKey = 'scope-account-a';
    let notifyRevision: ((revision: string) => void) | null = null;
    const nativeReadStarted = deferred<void>();
    const releaseNativeRead = deferred<void>();
    let holdFirstRead = true;
    const declaration: PluginAgentContributionV2 = {
      ...codexContribution,
      surfaces: {
        externalSession: {
          sources: [{
            ...codexContribution.surfaces.externalSession.sources[0],
            // A declared stable source key may keep its identity when its
            // configured physical root changes between Accounts.
            key: { segments: [{ kind: 'literal', value: 'stable-source' }] },
            instances: [
              { kind: 'default', constants: { home: 'user' } },
              { kind: 'agentSettingOverride', settingId: 'configuredHome', field: 'homePath', normalization: 'configuredPath', constants: { home: 'user' } },
            ],
          }],
        },
      },
    };
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({ candidates: [{ remoteSessionId: 'remote-1', updatedAtMs: 1 }], nextCursor: null }),
      resolveLinkIdentity: async ({ source, remoteSessionId }) => {
        if (holdFirstRead) {
          holdFirstRead = false;
          nativeReadStarted.resolve();
          await releaseNativeRead.promise;
        }
        return { source, remoteSessionId };
      },
      pageTranscript: async () => ({ items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const lifecycle = await createLiveConfiguredPluginExternalSessionsAdapter({
      agents: [agent(declaration)],
      readAccount: async () => ({ connectedServicesV2: [] }),
      readConfiguredSettings: async () => new Map([[declaration.id, { configuredHome: `/${revision}` }]]),
      readAccountRevision: () => revision,
      readAccountScopeKey: () => scopeKey,
      subscribeAccountRevision: (listener) => {
        notifyRevision = listener;
        return () => { notifyRevision = null; };
      },
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
    });
    const ref = { agentId: 'codex', sourceId: 'stable-source', remoteSessionId: 'remote-1' };
    const resolve = async (accountScopeKey: string, homePath: string) => path === 'author'
      ? lifecycle.resolveAuthorSource(ref, { accountScopeKey })
      : lifecycle.admitPersistedTakeoverSource({
        agentId: ref.agentId,
        remoteSessionId: ref.remoteSessionId,
        source: { kind: 'codexHome', home: 'user', homePath },
        accountScopeKey,
      });
    try {
      const admittedA = resolve('scope-account-a', '/account-a');
      // Attach before retirement so a rejected old implementation is observed.
      const settledA = Promise.allSettled([admittedA]);
      await nativeReadStarted.promise;
      revision = 'account-b';
      scopeKey = 'scope-account-b';
      (notifyRevision as ((revision: string) => void) | null)?.(revision);
      await vi.waitFor(async () => {
        expect((await lifecycle.authorService.capabilities()).list).toEqual({ status: 'available' });
      });
      const staleA = resolve('scope-account-a', '/account-a');
      const freshB = resolve('scope-account-b', '/account-b');
      const settledNext = Promise.allSettled([staleA, freshB]);
      releaseNativeRead.resolve();

      expect([...(await settledA), ...(await settledNext)]).toEqual([
        { status: 'fulfilled', value: { source: { kind: 'codexHome', home: 'user', homePath: '/account-a' } } },
        path === 'persisted'
          ? { status: 'fulfilled', value: null }
          : { status: 'rejected', reason: expect.objectContaining({ code: 'plugin_external_sources_unavailable' }) },
        { status: 'fulfilled', value: { source: { kind: 'codexHome', home: 'user', homePath: '/account-b' } } },
      ]);
    } finally {
      releaseNativeRead.resolve();
      lifecycle.dispose();
    }
  });

  it.each([
    { name: 'profile B without a settings snapshot', profiles: true, settingsScope: undefined, expectedScope: 'scope-a', allowed: false },
    { name: 'profile B with settings A', profiles: true, settingsScope: 'scope-a', expectedScope: 'scope-a', allowed: false },
    { name: 'fresh profile B without a settings snapshot', profiles: true, settingsScope: undefined, expectedScope: 'scope-b', allowed: true },
    { name: 'independent default without Account projections', profiles: false, settingsScope: undefined, expectedScope: 'scope-a', allowed: true },
    { name: 'independent default with unrelated Settings B', profiles: false, settingsScope: 'scope-b', expectedScope: 'scope-a', allowed: true },
    { name: 'independent default beside profile B', profiles: true, settingsScope: undefined, expectedScope: 'scope-a', allowed: true, targetDefault: true },
  ])('qualifies the captured profile Account separately from Settings: $name', async (row) => {
    const { profiles, settingsScope, expectedScope, allowed } = row;
    const targetDefault = 'targetDefault' in row && row.targetDefault;
    await withTemporaryActiveServerDir(async (activeServerDir) => {
      const definition: PluginAgentContributionV2 = profiles ? {
        ...codexContribution,
        surfaces: {
          externalSession: {
            sources: [{
              ...codexContribution.surfaces.externalSession.sources[0],
              instances: [
                ...codexContribution.surfaces.externalSession.sources[0].instances,
                { kind: 'agentSettingOverride', settingId: 'configuredHome', field: 'homePath', normalization: 'configuredPath', constants: { home: 'user' } },
              ],
            }],
          },
        },
      } : {
        ...codexContribution,
        surfaces: {
          externalSession: {
            sources: [{ ...codexContribution.surfaces.externalSession.sources[0], instances: [{ kind: 'default', constants: { home: 'user' } }] }],
          },
        },
      };
      const account: ConfiguredExternalSessionSourceAccountProjection = profiles ? {
        accountScopeKey: 'scope-b',
        connectedServicesV2: [{
          serviceId: 'openai-codex',
          profiles: [{ profileId: 'work', status: 'connected' as const, kind: 'oauth' as const, providerEmail: null,
            providerAccountId: null, expiresAt: null, lastUsedAt: null, health: null }],
          groups: [],
        }],
      } : { connectedServicesV2: [] };
      const lifecycle = await createLiveConfiguredPluginExternalSessionsAdapter({
        agents: [agent(definition)],
        activeServerDir,
        readAccount: async () => account,
        readConfiguredSettings: async () => profiles && settingsScope
          ? new Map([[definition.id, { configuredHome: '/settings-a' }]]) : new Map(),
        readAccountScopeKey: () => settingsScope,
        readAccountRevision: () => 'stable',
        subscribeAccountRevision: () => () => {},
        isCurrent: () => true,
        resolveProviderOps: async () => ({
          validateSource: async ({ source }) => ({ ok: true, source }),
          listCandidates: async () => ({ candidates: [], nextCursor: null }),
          resolveLinkIdentity: resolveExactLinkIdentity,
          pageTranscript: async () => ({ items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false }),
          readAfterTranscript: async () => ({ outcome: 'already_current' }),
        }),
      });
      try {
        const admission = lifecycle.resolveAuthorSource({
          agentId: 'codex',
          sourceId: profiles && !targetDefault ? (await connectedCodexSource(activeServerDir, 'work')).sourceId : 'codexHome:user:::',
          remoteSessionId: 'remote-1',
        }, { accountScopeKey: expectedScope });
        if (allowed) {
          await expect(admission).resolves.toMatchObject({ source: { home: profiles && !targetDefault ? 'connectedService' : 'user' } });
        } else {
          await expect(admission).rejects.toMatchObject({ code: 'plugin_external_sources_unavailable' });
        }
      } finally {
        lifecycle.dispose();
      }
    });
  });

  it('keeps every other Agent and the current-global service available when one Agent refuses its own source', async () => {
    const flakyContribution: PluginAgentContributionV2 = {
      ...codexContribution,
      id: 'flaky',
      title: 'Flaky',
    };
    const flakyAgent = agent(flakyContribution, 'acme.flaky');
    const healthyOps: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({
        candidates: [{ remoteSessionId: 'healthy-remote', updatedAtMs: 1 }],
        nextCursor: null,
      }),
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const flakyValidate = vi.fn<ExternalSessionProviderOps['validateSource']>(async () => {
      throw new Error('flaky agent home probe failed');
    });

    const lifecycle = await createLiveConfiguredPluginExternalSessionsAdapter({
      agents: [agent(), flakyAgent],
      readAccount: async () => ({ connectedServicesV2: [] }),
      readAccountRevision: () => 'settings:1',
      subscribeAccountRevision: () => () => {},
      isCurrent: () => true,
      resolveProviderOps: async (agentId) => (agentId === 'flaky'
        ? { ...healthyOps, validateSource: flakyValidate }
        : healthyOps),
    });

    try {
      expect(flakyValidate).toHaveBeenCalledOnce();
      expect((await lifecycle.authorService.capabilities()).list).toEqual({ status: 'available' });
      const listed = await lifecycle.authorService.list({ agentId: 'codex' });
      expect(listed.items[0]?.ref).toMatchObject({
        agentId: 'codex',
        remoteSessionId: 'healthy-remote',
      });
      await expect(lifecycle.authorService.list({ agentId: 'flaky' })).rejects.toMatchObject({
        code: 'plugin_external_source_unavailable',
      });
      // A non-retryable refusal stays the source's state for this Account revision.
      expect(flakyValidate).toHaveBeenCalledOnce();
      expect(lifecycle.sourceRefusals).toEqual([{
        agentId: 'flaky',
        code: 'provider_source_invalid',
        message: expect.stringMatching(/agent 'flaky'/i),
      }]);
    } finally {
      lifecycle.dispose();
    }
  });

  it.each(['connected Codex profile', 'Auggie home'] as const)(
    'continues a Codex list while the %s is unavailable and retries on a fresh list',
    async unavailableSource => withTemporaryActiveServerDir(async root => {
      const connected = unavailableSource === 'connected Codex profile';
      const profile = await connectedCodexSource(root, 'work');
      const codex = agent(readManifestAgentContribution(CODEX_PLUGIN_MANIFEST, 'codex'));
      const auggie = agent(readManifestAgentContribution(AUGGIE_PLUGIN_MANIFEST, 'auggie'), AUGGIE_PLUGIN_MANIFEST.id);
      const codexHome = join(root, 'codex');
      const augmentHome = join(root, '.augment');
      await mkdir(join(codexHome, 'sessions'), { recursive: true });
      const codexOps = providerOpsFromRealContribution(await loadCodexExternalSessionsContribution({
        env: { HOME: root, USERPROFILE: root, CODEX_HOME: codexHome },
      }));
      const auggiePath = '../../../../../packages/plugins/auggie/src/agent/surfaces/sessions/external/contribution.js';
      const { createAuggieExternalSessionsContribution } = await import(auggiePath) as Readonly<{
        createAuggieExternalSessionsContribution(env: NodeJS.ProcessEnv): AgentExternalSessionsContribution;
      }>;
      const auggieOps = providerOpsFromRealContribution(
        createAuggieExternalSessionsContribution({ HOME: root, USERPROFILE: root }),
        { pluginId: AUGGIE_PLUGIN_MANIFEST.id, agentId: auggie.id },
      );
      const lifecycle = await createLiveConfiguredPluginExternalSessionsAdapter({
        agents: connected ? [codex] : [codex, auggie],
        activeServerDir: root,
        readAccount: async () => ({
          connectedServicesV2: connected ? [{
            serviceId: 'openai-codex',
            profiles: [{
              profileId: 'work', status: 'connected', kind: 'oauth', providerEmail: null,
              providerAccountId: null, expiresAt: null, lastUsedAt: null, health: null,
            }],
            groups: [],
          }] : [],
        }),
        readAccountRevision: () => 'settings:1',
        subscribeAccountRevision: () => () => {},
        isCurrent: () => true,
        resolveProviderOps: async agentId => agentId === auggie.id ? auggieOps : {
          ...codexOps,
          // Model two pages at the native candidate-read boundary while using
          // the real providers to resolve and recover the missing sources.
          listCandidates: async ({ cursor }) => ({
            candidates: [cursor
              ? { remoteSessionId: 'oldest', updatedAtMs: 1 }
              : { remoteSessionId: 'newest', updatedAtMs: 2 }],
            nextCursor: cursor ? null : 'native:2',
          }),
        },
      });
      try {
        expect((await lifecycle.authorService.capabilities()).list).toEqual({ status: 'available' });
        expect(lifecycle.sourceRefusals).toEqual([expect.objectContaining({
          agentId: connected ? codex.id : auggie.id,
          providerCode: 'unavailable',
          retryable: true,
        })]);
        const query = { agentId: codex.id, limit: 1 };
        const first = await lifecycle.authorService.list(query);
        expect(first.items).toMatchObject([{ ref: { remoteSessionId: 'newest' } }]);
        expect(first.nextCursor).toMatch(/^plugin_external_sessions_v1_/);
        const continuation = { ...query, cursor: first.nextCursor! };
        await expect(lifecycle.authorService.list(continuation)).resolves.toMatchObject({
          items: [{ ref: { remoteSessionId: 'oldest' } }], nextCursor: null,
        });
        await expect(lifecycle.authorService.list(continuation)).rejects.toMatchObject({
          code: 'plugin_external_cursor_invalid',
        });

        await mkdir(join(connected ? profile.source.homePath : augmentHome, 'sessions'), { recursive: true });
        await lifecycle.authorService.list(query);
        expect(lifecycle.sourceRefusals).toEqual([]);
      } finally {
        await lifecycle.dispose();
      }
    }),
  );

  it('asks the provider again on the next demand after a retryable startup refusal, without an Account revision', async () => {
    let isolationReady = false;
    const validateSource = vi.fn<ExternalSessionProviderOps['validateSource']>(async ({ source }) => {
      if (!isolationReady) {
        throw new ExternalSessionProviderFailureError({
          code: 'unavailable',
          message: 'external_sessions_agent_isolation_unavailable',
          operation: 'resolveSource',
          retryable: true,
        });
      }
      return { ok: true, source };
    });
    const ops: ExternalSessionProviderOps = {
      validateSource,
      listCandidates: async () => ({ candidates: [{ remoteSessionId: 'remote-1', updatedAtMs: 1 }], nextCursor: null }),
      resolveLinkIdentity: async ({ source, remoteSessionId }) => ({ source, remoteSessionId }),
      pageTranscript: async () => ({ items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const lifecycle = await createLiveConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      readAccount: async () => ({ connectedServicesV2: [] }),
      readAccountRevision: () => 'settings:1',
      subscribeAccountRevision: () => () => {},
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
    });
    try {
      expect(lifecycle.sourceRefusals).toEqual([expect.objectContaining({
        agentId: 'codex', code: 'provider_source_invalid', providerCode: 'unavailable',
      })]);
      isolationReady = true;

      await expect(lifecycle.admitPersistedTakeoverSource({
        agentId: 'codex',
        remoteSessionId: 'remote-1',
        source: { kind: 'codexHome', home: 'user' },
      })).resolves.toEqual({
        source: { kind: 'codexHome', home: 'user' },
      });
      expect(lifecycle.sourceRefusals).toEqual([]);
      const listed = await lifecycle.authorService.list({ agentId: 'codex' });
      expect(listed.items[0]?.ref).toMatchObject({ agentId: 'codex', remoteSessionId: 'remote-1' });
    } finally {
      lifecycle.dispose();
    }
  });

  it('publishes only the latest admitted source refusals after an Account revision', async () => {
    const flakyContribution: PluginAgentContributionV2 = {
      ...codexContribution,
      id: 'flaky-diagnostics',
      title: 'Flaky diagnostics',
    };
    const flakyAgent = agent(flakyContribution, 'acme.flaky-diagnostics');
    let revision = 'settings:1';
    const notifyRevision: {
      current: ((next: string) => void) | null;
    } = { current: null };
    let refuseFlaky = false;
    const published: Array<readonly Readonly<{
      agentId: string;
      code: string;
      message: string;
    }>[]> = [];
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({ candidates: [], nextCursor: null }),
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const lifecycle = await createLiveConfiguredPluginExternalSessionsAdapter({
      agents: [agent(), flakyAgent],
      readAccount: async () => ({ connectedServicesV2: [] }),
      readAccountRevision: () => revision,
      subscribeAccountRevision: (listener) => {
        notifyRevision.current = listener;
        return () => { notifyRevision.current = null; };
      },
      isCurrent: () => true,
      resolveProviderOps: async (agentId) => (
        agentId === flakyAgent.id && refuseFlaky
          ? { ...ops, validateSource: async () => { throw new Error('refused latest source'); } }
          : ops
      ),
      onSourceRefusalsChanged: (refusals) => published.push(refusals),
    });

    try {
      expect(published).toEqual([[]]);

      refuseFlaky = true;
      revision = 'settings:2';
      notifyRevision.current?.(revision);
      await vi.waitFor(() => expect(published).toEqual([
        [],
        [expect.objectContaining({
          agentId: flakyAgent.id,
          code: 'provider_source_invalid',
        })],
      ]));

      refuseFlaky = false;
      revision = 'settings:3';
      notifyRevision.current?.(revision);
      await vi.waitFor(() => expect(published).toEqual([
        [],
        [expect.objectContaining({ agentId: flakyAgent.id })],
        [],
      ]));
    } finally {
      lifecycle.dispose();
    }
  });

  it('rebuilds configured sources across account removal, reconnect, and profile switch', async () => {
    let revision = 'settings:1';
    let notifyRevision: ((next: string) => void) | null = null;
    const connectedAccount = (profileId: string): ConfiguredExternalSessionSourceAccountProjection => ({
      connectedServicesV2: [{
        serviceId: 'openai-codex',
        profiles: [{
          profileId, status: 'connected', kind: 'oauth', providerEmail: null,
          providerAccountId: null, expiresAt: null, lastUsedAt: null, health: null,
        }],
        groups: [],
      }],
    });
    let account = connectedAccount('work');
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async ({ source }) => ({
        candidates: [{
          remoteSessionId: (source as { connectedServiceProfileId?: string }).connectedServiceProfileId ?? 'default',
          updatedAtMs: 1,
        }],
        nextCursor: null,
      }),
      pageTranscript: async () => ({ items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    await withTemporaryActiveServerDir(async (activeServerDir) => {
      const workSource = await connectedCodexSource(activeServerDir, 'work');
      const backupSource = await connectedCodexSource(activeServerDir, 'backup');
      const lifecycle = await createLiveConfiguredPluginExternalSessionsAdapter({
        agents: [agent()],
        activeServerDir,
        readAccount: async () => account,
        readAccountRevision: () => revision,
        subscribeAccountRevision: (listener) => {
          notifyRevision = listener;
          return () => { notifyRevision = null; };
        },
        isCurrent: () => true,
        resolveProviderOps: async () => ops,
      });

      try {
        await expect(lifecycle.authorService.list({ sourceId: workSource.sourceId }))
          .resolves.toMatchObject({ items: [{ ref: { remoteSessionId: 'work' } }] });

        account = { connectedServicesV2: [] };
        revision = 'settings:2';
        (notifyRevision as ((next: string) => void) | null)?.(revision);
        await vi.waitFor(async () => expect((await lifecycle.authorService.capabilities()).list).toEqual({ status: 'available' }));
        await expect(lifecycle.authorService.list({ sourceId: workSource.sourceId }))
          .rejects.toMatchObject({ code: 'plugin_external_source_unavailable' });

        account = connectedAccount('backup');
        revision = 'settings:3';
        (notifyRevision as ((next: string) => void) | null)?.(revision);
        await vi.waitFor(async () => expect((await lifecycle.authorService.capabilities()).list).toEqual({ status: 'available' }));
        await expect(lifecycle.authorService.list({ sourceId: backupSource.sourceId }))
          .resolves.toMatchObject({ items: [{ ref: { remoteSessionId: 'backup' } }] });
      } finally {
        lifecycle.dispose();
      }
    });
  });

  it('coalesces rapid revisions and repairs a missed account notification from the canonical revision reader', async () => {
    let revision = 'settings:1';
    let account: ConfiguredExternalSessionSourceAccountProjection = { connectedServicesV2: [] };
    let notifyRevision: ((next: string) => void) | null = null;
    let releaseBlockedRead!: () => void;
    let blockNextRead = false;
    let readsInFlight = 0;
    let maxReadsInFlight = 0;
    const readAccount = vi.fn(async () => {
      readsInFlight += 1;
      maxReadsInFlight = Math.max(maxReadsInFlight, readsInFlight);
      if (blockNextRead) {
        blockNextRead = false;
        await new Promise<void>((resolve) => {
          releaseBlockedRead = resolve;
        });
      }
      readsInFlight -= 1;
      return account;
    });
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({ candidates: [], nextCursor: null }),
      pageTranscript: async () => ({ items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const lifecycle = await createLiveConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      readAccount,
      readAccountRevision: () => revision,
      subscribeAccountRevision: (listener) => {
        notifyRevision = listener;
        return () => { notifyRevision = null; };
      },
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
    });

    blockNextRead = true;
    revision = 'settings:2';
    (notifyRevision as ((next: string) => void) | null)?.(revision);
    await vi.waitFor(() => expect(readAccount).toHaveBeenCalledTimes(2));
    revision = 'settings:3';
    (notifyRevision as ((next: string) => void) | null)?.(revision);
    revision = 'settings:4';
    (notifyRevision as ((next: string) => void) | null)?.(revision);
    expect(readAccount).toHaveBeenCalledTimes(2);
    releaseBlockedRead();
    await vi.waitFor(async () => expect((await lifecycle.authorService.capabilities()).list).toEqual({ status: 'available' }));
    expect(readAccount).toHaveBeenCalledTimes(3);
    expect(maxReadsInFlight).toBe(1);

    // A throwing earlier listener in the snapshot owner can prevent this listener from
    // observing an emission. The canonical revision reader must still retire the stale
    // snapshot on the next public operation and schedule the replacement.
    account = { connectedServicesV2: [] };
    revision = 'settings:5';
    expect((await lifecycle.authorService.capabilities()).list).toEqual({
      status: 'unavailable',
      code: 'plugin_external_sources_reconfiguring',
    });
    await vi.waitFor(async () => expect((await lifecycle.authorService.capabilities()).list).toEqual({ status: 'available' }));
    expect(readAccount).toHaveBeenCalledTimes(4);
    lifecycle.dispose();
  });

  it('rebuilds one active configured composition for one accepted account revision', async () => {
    let revision = 'settings:1';
    let notifyRevision: ((next: string) => void) | null = null;
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({ candidates: [], nextCursor: null }),
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const resolveProviderOps = vi.fn(async (): Promise<ExternalSessionProviderOps> => ops);
    const lifecycle = await createLiveConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      readAccount: async () => ({ connectedServicesV2: [] }),
      readAccountRevision: () => revision,
      subscribeAccountRevision: (listener) => {
        notifyRevision = listener;
        return () => { notifyRevision = null; };
      },
      isCurrent: () => true,
      resolveProviderOps,
    });

    expect(resolveProviderOps).toHaveBeenCalledOnce();
    revision = 'settings:2';
    (notifyRevision as ((next: string) => void) | null)?.(revision);
    await vi.waitFor(async () => {
      expect((await lifecycle.authorService.capabilities()).list).toEqual({
        status: 'available',
      });
    });

    expect(resolveProviderOps).toHaveBeenCalledTimes(2);
    (notifyRevision as ((next: string) => void) | null)?.(revision);
    await Promise.resolve();
    expect(resolveProviderOps).toHaveBeenCalledTimes(2);
    lifecycle.dispose();
  });

  it('allows only one coalesced same-revision retry after a failed rebuild left no active composition', async () => {
    let revision = 'settings:1';
    let notifyRevision: ((next: string) => void) | null = null;
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({ candidates: [], nextCursor: null }),
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const readAccount = vi.fn(async (): Promise<ConfiguredExternalSessionSourceAccountProjection> => {
      if (readAccount.mock.calls.length === 2) {
        throw new Error('account rebuild failed');
      }
      return { connectedServicesV2: [] };
    });
    const resolveProviderOps = vi.fn(async (): Promise<ExternalSessionProviderOps> => ops);
    const lifecycle = await createLiveConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      readAccount,
      readAccountRevision: () => revision,
      subscribeAccountRevision: (listener) => {
        notifyRevision = listener;
        return () => { notifyRevision = null; };
      },
      isCurrent: () => true,
      resolveProviderOps,
    });

    revision = 'settings:2';
    (notifyRevision as ((next: string) => void) | null)?.(revision);
    await vi.waitFor(() => expect(readAccount).toHaveBeenCalledTimes(2));

    (notifyRevision as ((next: string) => void) | null)?.(revision);
    (notifyRevision as ((next: string) => void) | null)?.(revision);
    await vi.waitFor(() => expect(readAccount).toHaveBeenCalledTimes(3));
    await vi.waitFor(async () => {
      expect((await lifecycle.authorService.capabilities()).list).toEqual({
        status: 'available',
      });
    });
    await expect(lifecycle.authorService.list()).resolves.toMatchObject({
      items: [],
    });

    (notifyRevision as ((next: string) => void) | null)?.(revision);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(readAccount).toHaveBeenCalledTimes(3);
    expect(resolveProviderOps).toHaveBeenCalledTimes(2);
    lifecycle.dispose();
  });

  it('finishes initialization on the newest revision and unsubscribes exactly once', async () => {
    let revision = 'settings:1';
    let notifyRevision: ((next: string) => void) | null = null;
    let releaseInitialRead!: () => void;
    const initialRead = new Promise<void>((resolve) => {
      releaseInitialRead = resolve;
    });
    const readAccount = vi.fn(async () => {
      if (readAccount.mock.calls.length === 1) await initialRead;
      return { connectedServicesV2: [] };
    });
    const unsubscribe = vi.fn();
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({ candidates: [], nextCursor: null }),
      pageTranscript: async () => ({ items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const lifecyclePromise = createLiveConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      readAccount,
      readAccountRevision: () => revision,
      subscribeAccountRevision: (listener) => {
        notifyRevision = listener;
        return unsubscribe;
      },
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
    });
    await vi.waitFor(() => expect(readAccount).toHaveBeenCalledOnce());
    revision = 'settings:2';
    (notifyRevision as ((next: string) => void) | null)?.(revision);
    releaseInitialRead();

    const lifecycle = await lifecyclePromise;
    expect(readAccount).toHaveBeenCalledTimes(2);
    expect((await lifecycle.authorService.capabilities()).list).toEqual({ status: 'available' });
    lifecycle.dispose();
    lifecycle.dispose();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('awaits the admitted source-reconfiguration event before starting follow once', async () => {
    let revision = 'settings:1';
    let notifyRevision: ((next: string) => void) | null = null;
    let releaseRebuild!: () => void;
    const rebuildBlocked = new Promise<void>((resolve) => {
      releaseRebuild = resolve;
    });
    const readAccount = vi.fn(async () => {
      if (readAccount.mock.calls.length === 2) await rebuildBlocked;
      return { connectedServicesV2: [] };
    });
    const followTranscript = vi.fn(async () => ({
      status: 'following' as const,
      startingCursor: revision,
      subscription: { dispose: async () => undefined },
    }));
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({
        candidates: [{ remoteSessionId: 'remote-1', updatedAtMs: 1 }],
        nextCursor: null,
      }),
      resolveLinkIdentity: resolveExactLinkIdentity,
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const lifecycle = await createLiveConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      readAccount,
      readAccountRevision: () => revision,
      subscribeAccountRevision: (listener) => {
        notifyRevision = listener;
        return () => { notifyRevision = null; };
      },
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
      followTranscript,
    });
    const listed = await lifecycle.authorService.list();
    const followedRef = listed.items[0]!.ref;

    revision = 'settings:2';
    (notifyRevision as ((next: string) => void) | null)?.(revision);
    await vi.waitFor(() => expect(readAccount).toHaveBeenCalledTimes(2));
    let settled = false;
    const followed = lifecycle.authorService.followTranscript(
      followedRef,
      {},
      vi.fn(),
    ).then((result) => {
      settled = true;
      return result;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(followTranscript).not.toHaveBeenCalled();
    expect((await lifecycle.authorService.capabilities()).follow).toEqual({
      status: 'unavailable',
      code: 'plugin_external_sources_reconfiguring',
    });

    releaseRebuild();
    const result = await followed;
    expect(result.status).toBe('following');
    expect(followTranscript).toHaveBeenCalledOnce();
    if (result.status === 'following') await result.subscription.dispose();
    lifecycle.dispose();
  });

  it('recreates the live adapter from the current account revision after disposal', async () => {
    let revision = 'settings:1';
    const listeners = new Set<(next: string) => void>();
    const followReleases = [vi.fn(async () => undefined), vi.fn(async () => undefined)];
    let followLeaseIndex = 0;
    const followTranscript = vi.fn(async (input: Readonly<{
      options: Readonly<{ signal?: AbortSignal }>;
    }>) => {
      const dispose = followReleases[followLeaseIndex++]!;
      input.options.signal?.addEventListener('abort', () => {
        void dispose();
      }, { once: true });
      return {
        status: 'following' as const,
        startingCursor: revision,
        subscription: { dispose },
      };
    });
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({ candidates: [{ remoteSessionId: revision, updatedAtMs: 1 }], nextCursor: null }),
      resolveLinkIdentity: resolveExactLinkIdentity,
      pageTranscript: async () => ({ items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const create = async () => await createLiveConfiguredPluginExternalSessionsAdapter({
      agents: [agent()],
      readAccount: async () => ({ connectedServicesV2: [] }),
      readAccountRevision: () => revision,
      subscribeAccountRevision: (listener) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
      isCurrent: () => true,
      resolveProviderOps: async () => ops,
      followTranscript,
    });

    const first = await create();
    const firstList = await first.authorService.list();
    expect(firstList).toMatchObject({
      items: [{ ref: { remoteSessionId: 'settings:1' } }],
    });
    const firstFollow = await first.authorService.followTranscript(
      firstList.items[0]!.ref,
      {},
      vi.fn(),
    );
    expect(firstFollow.status).toBe('following');
    first.dispose();
    await vi.waitFor(() => expect(followReleases[0]).toHaveBeenCalledOnce());
    expect(listeners).toHaveLength(0);

    revision = 'settings:2';
    const second = await create();
    const secondList = await second.authorService.list();
    expect(secondList).toMatchObject({
      items: [{ ref: { remoteSessionId: 'settings:2' } }],
    });
    const secondFollow = await second.authorService.followTranscript(
      secondList.items[0]!.ref,
      {},
      vi.fn(),
    );
    expect(secondFollow.status).toBe('following');
    expect(listeners).toHaveLength(1);
    second.dispose();
    await vi.waitFor(() => expect(followReleases[1]).toHaveBeenCalledOnce());
    expect(listeners).toHaveLength(0);
  });

  it('rejects noncanonical transcript identities, timestamps, and terminal observations from author follow events', async () => {
    const invalidItems = [
      { id: ' source-event-1 ', timestampMs: 1, kind: 'event' },
      { id: 'source-event-1', timestampMs: 1.5, kind: 'event' },
      { id: 'source-event-1', timestampMs: 1, kind: 'source_observation' },
    ] as const;
    const ops: ExternalSessionProviderOps = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({
        candidates: [{ remoteSessionId: 'remote-1', updatedAtMs: 1 }],
        nextCursor: null,
      }),
      resolveLinkIdentity: resolveExactLinkIdentity,
      pageTranscript: async () => ({
        items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false,
      }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };

    for (const item of invalidItems) {
      const adapter = await createConfiguredPluginExternalSessionsAdapter({
        agents: [agent()],
        account: { connectedServicesV2: [] },
        basis: { accountSettingsRevision: 'account:1' },
        readCurrentBasis: () => ({ accountSettingsRevision: 'account:1' }),
        isCurrent: () => true,
        resolveProviderOps: async () => ops,
        followTranscript: async ({ listener }) => {
          await listener({
            kind: 'data',
            items: [{ ...item, data: { provider: 'source' } }],
            fromCursor: null,
            nextCursor: 'cursor-1',
          } as HostExternalTranscriptFollowEvent);
          return {
            status: 'following' as const,
            startingCursor: 'cursor-1',
            subscription: { dispose: async () => undefined },
          };
        },
      });
      const listed = await adapter.authorService.list();

      await expect(adapter.authorService.followTranscript(
        listed.items[0]!.ref,
        {},
        async () => undefined,
      )).rejects.toMatchObject({ code: 'plugin_external_follow_event_invalid' });
    }
  });
});
