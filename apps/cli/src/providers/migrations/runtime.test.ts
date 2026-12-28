import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';

import * as persistenceBoundary from '@/persistence';
import { configuration } from '@/configuration';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveBuiltInContributions } from '@/plugins/projection/registry/resolveBuiltInContributions';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol';
import { DaemonProviderProfileMigrationConflictConfirmResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { AIBackendProfileSchema } from '@happier-dev/protocol/profiles/backendProfileSchema';
import { PROFILE_PROVIDER_CONVERSION_ROUTE_V1, ProfileProviderConversionMutationV1Schema, ProfileRecordV1Schema } from '@happier-dev/protocol/profiles/profileRecordV1';
import { DEFAULT_PROVIDER_SETTINGS_V1, ProviderSettingsV1Schema } from '@happier-dev/protocol/providers/settings/v1';
import { PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, ProviderConnectionsCatalogV1Schema,
  splitProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { REMOTE_HOST_ROWS_ROUTE_V1 } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';
import { NOTIFICATION_CHANNELS_ROUTE_V1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { CONNECTED_PRESENTATION_ROWS_ROUTE_V1, CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryRowsListResponseV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';

import { classifyLegacyProfileMigrationConflictsV1 } from '@happier-dev/protocol/providers/migrations/conflictsV1';

import { buildLegacyProfileMigrationContext } from './buildContext';
import { authorizeLegacyProfileMigrationContext } from './authorizeContext';
import { createProviderOperationLifetime } from '../operationLifetime';
import { createLegacyProfileMigrationRpcServices } from './rpc';
import { confirmLegacyProfileMigrationConflict } from './runtime';

const dnsLookup = vi.hoisted(() => vi.fn(async (_hostname: string) => [{ address: '8.8.8.8', family: 4 }]));

// OS lookup is the real network-admission boundary; preserve all other DNS APIs.
vi.mock('node:dns/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:dns/promises')>(),
  lookup: dnsLookup,
}));

describe('public legacy Profile conflict confirmation', () => {
  afterAll(async () => { await pluginReloadController.shutdown(); });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetActiveAccountSettingsSnapshotForTests();
  });

  it.each([
    { label: 'public DNS grants the reviewed Account intent', address: '8.8.8.8', staleReview: false, changedWinnerEndpoint: false },
    { label: 'private DNS keeps reviewed intent without an automatic Account grant', address: '192.168.1.10', staleReview: false, changedWinnerEndpoint: false },
    { label: 'changed source credential refuses an old review without effects', address: '8.8.8.8', staleReview: true, changedWinnerEndpoint: false },
    { label: 'changed winner endpoint refuses the captured review without effects', address: '8.8.8.8', staleReview: false, changedWinnerEndpoint: true },
    { label: 'keeps the existing model after reviewing a Profile without its model', address: '8.8.8.8', staleReview: false, changedWinnerEndpoint: false, discardLegacyModel: true },
    { label: 'another migration candidate keeps its Profile', address: '8.8.8.8', staleReview: false, changedWinnerEndpoint: false, discardLegacyModel: true, unrelatedProfile: 'candidate' },
    { label: 'reviewed Profile endpoints alone are compared', address: '8.8.8.8', staleReview: false, changedWinnerEndpoint: false, discardLegacyModel: true, unrelatedProfile: 'winner' },
  ])('$label', async ({ address, staleReview, changedWinnerEndpoint, discardLegacyModel = false, unrelatedProfile }) => {
    dnsLookup.mockResolvedValue([{ address, family: 4 }]);
    // Use actual bundled manifest declarations and the real runtime producer.
    // The CLI runner owns this process's isolated temporary Home and cleanup.
    const bundledProviders = resolveBuiltInContributions().providers;
    const provider = bundledProviders.find(entry =>
      entry.definition.legacyProfileMigrations?.some(descriptor => descriptor.sourceProfileId === 'deepseek'));
    if (!provider) throw new Error('Expected the bundled DeepSeek migration declaration');
    const minimax = unrelatedProfile ? bundledProviders.find(entry =>
      entry.definition.legacyProfileMigrations?.some(descriptor => descriptor.sourceProfileId === 'minimax')) : undefined;
    if (unrelatedProfile && !minimax) throw new Error('Expected the bundled MiniMax migration declaration');
    if (minimax) vi.stubEnv('MINIMAX_MODEL', 'MiniMax-M3');
    const providers = minimax ? [provider, minimax] : [provider];
    const registry = await resolveExecutablePluginRuntimeRegistry({
      happyHomeDir: configuration.happyHomeDir,
      contributes: createResolvedContributionRegistry({ providers }),
    });
    await pluginReloadController.adoptPreparedRuntimeRegistry({
      registry,
      changedPluginIds: providers.map(({ pluginId }) => pluginId),
      runningSessionDisposition: 'retainRunningSessions',
    });
    const descriptor = provider.definition.legacyProfileMigrations?.find(entry => entry.sourceProfileId === 'deepseek');
    if (!descriptor?.credentialBinding || !descriptor.primaryModel) throw new Error('Expected credential and model migration declarations');
    if (descriptor.primaryModel.legacyProcessEnvAlias) vi.stubEnv(descriptor.primaryModel.legacyProcessEnvAlias, '');
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'conflict-review-account' })).toString('base64url')}.signature`, encryption: null };
    const sourceReference = formatSharedSavedSecretRefV1('review-source-key');
    const winnerReference = formatSharedSavedSecretRefV1('review-winner-key');
    let raw: Record<string, unknown> = { unrelatedPreference: { keep: true } };
    const miniMaxDescriptor = minimax?.definition.legacyProfileMigrations?.find(entry => entry.sourceProfileId === 'minimax');
    const miniMaxRecord = miniMaxDescriptor && ProfileRecordV1Schema.parse({
      v: 1, id: 'minimax', enabled: true, promptStack: [], secretBindings: { MINIMAX_AUTH_TOKEN: sourceReference },
      definition: { kind: 'legacy', profile: AIBackendProfileSchema.parse({
        id: 'minimax', name: 'MiniMax',
        environmentVariables: [...miniMaxDescriptor.migratedEnvironmentVariables, ...miniMaxDescriptor.retainedEnvironmentVariables],
        createdAt: 1, updatedAt: 1,
      }) },
    });
    // The Profile lives in its own row; Settings no longer hold a copy.
    let profileRow = { id: 'deepseek', revision: 1, record: ProfileRecordV1Schema.parse({ v: 1, id: 'deepseek', enabled: true, promptStack: [],
      definition: { kind: 'legacy', profile: AIBackendProfileSchema.parse({ id: 'deepseek', name: 'Reviewed DeepSeek',
        environmentVariables: [...descriptor.migratedEnvironmentVariables, ...descriptor.retainedEnvironmentVariables],
        createdAt: 1, updatedAt: 1 }) },
      secretBindings: { [descriptor.credentialBinding.legacyEnvVarName]: sourceReference } }) };
    if (profileRow.record.definition.kind !== 'legacy') throw new Error('Expected the reviewed Profile');
    const reviewedSource = { ...raw, profiles: [profileRow.record.definition.profile, ...(miniMaxRecord?.definition.kind === 'legacy' ? [miniMaxRecord.definition.profile] : [])], profileEnabledById: { deepseek: true },
      secretBindingsByProfileId: { ...(minimax ? { minimax: { MINIMAX_AUTH_TOKEN: sourceReference } } : {}), deepseek: profileRow.record.secretBindings } };
    const providersByContributionKey = registry.contributes.providersByContributionKey;
    if (!providersByContributionKey) throw new Error('Expected the canonical typed Provider contribution map');
    const baseContext = buildLegacyProfileMigrationContext({ rawSettings: reviewedSource,
      providerSettings: DEFAULT_PROVIDER_SETTINGS_V1, authoringMemory: { lastUsedProfile: null },
      providersByContributionKey, allocatedConnectionIdsBySourceProfileId: { deepseek: 'pc-review-candidate', minimax: 'pc-minimax-candidate' },
      migratedAt: 20, processEnv: process.env });
    const candidate = baseContext.candidates.find(entry => entry.kind === 'connection' && entry.sourceProfileId === 'deepseek');
    if (!candidate || candidate.kind !== 'connection' || !candidate.selectedModel) throw new Error('Expected a model-bearing migration candidate');
    const winnerId = ProviderConnectionIdSchema.parse('pc-review-winner');
    const existingModel = { id: 'existing-model', addedAt: 1 };
    const agentTargetKey = candidate.selectedModel.agentTargetKey;
    const existingDefaults = { [agentTargetKey]: {
      v: 1,
      ref: { agentTargetKey, providerConnectionId: winnerId, modelId: existingModel.id },
      updatedAt: 1,
    } };
    if (discardLegacyModel) {
      expect(candidate.selectedModelOrigin).toBe('implicit_default');
      raw.providerDefaultModelSelectionsByAgentTargetKeyV1 = existingDefaults;
    }
    const unrelated = baseContext.candidates.find(entry => entry.kind === 'connection' && entry.sourceProfileId === 'minimax');
    if (minimax && unrelated?.kind !== 'connection') throw new Error('Expected an unrelated MiniMax candidate');
    const miniMaxWinner = unrelatedProfile === 'winner' && unrelated?.kind === 'connection' ? {
      ...unrelated.connection, id: 'pc-minimax-winner', revision: 1,
      endpointOverrides: [{ endpointTemplateId: minimax!.definition.endpointTemplates[0]!.id, baseUrl: 'https://other-preset.example/v1' }],
    } : undefined;
    const initialSettings = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1,
      connections: [{ ...candidate.connection, id: winnerId, revision: 1 }, ...(miniMaxWinner ? [miniMaxWinner] : [])],
      secretBindingsByConnectionId: { [winnerId]: { account: { [descriptor.credentialBinding.credentialSlotId]: winnerReference } } },
      ...(discardLegacyModel ? {
        defaultsByAgentTargetKey: existingDefaults,
        manualModelsByConnectionId: { [winnerId]: [existingModel] },
      } : {}),
    });
    const authorizationInput = { rawSettings: reviewedSource, context: baseContext, providersByContributionKey, machineId: 'machine-review' };
    const conflict = classifyLegacyProfileMigrationConflictsV1(initialSettings, baseContext).pendingConflicts?.[0];
    if (!conflict) throw new Error('Expected a credential conflict requiring review');
    expect(conflict.kinds).toContain('credential_binding');
    const settings = ProviderSettingsV1Schema.parse({ ...initialSettings,
      migration: { v: 1, completedSources: [], pendingCustomProfileIds: [], pendingConflicts: [conflict] },
    });
    const currentConflict = (await authorizeLegacyProfileMigrationContext({ ...authorizationInput,
      providerSettings: settings,
      lifetime: createProviderOperationLifetime({}),
    })).pendingConflicts?.[0];
    if (!currentConflict) throw new Error('Expected exact current pending review facts');
    let catalog = splitProviderSettingsV1(settings).catalog;
    if (staleReview) {
      // Ordinary credential conflict kinds now disappear, but unresolved review
      // intent remains. The public owner must freshly capture these source facts.
      profileRow = { ...profileRow, revision: 2, record: { ...profileRow.record,
        secretBindings: { [descriptor.credentialBinding.legacyEnvVarName]: winnerReference } } };
    }
    if (changedWinnerEndpoint) {
      const endpoint = provider.definition.endpointTemplates.find(template => template.baseUrl);
      if (!endpoint) throw new Error('Expected a declared bundled endpoint for the persisted winner override');
      // A different public endpoint is a new reviewed destination even though
      // all credential, model and default-selection conflict facts are unchanged.
      catalog = splitProviderSettingsV1(ProviderSettingsV1Schema.parse({ ...settings,
        connections: settings.connections.map(connection => connection.id === winnerId ? {
          ...connection, revision: connection.revision + 1, updatedAt: 21,
          endpointOverrides: [{ endpointTemplateId: endpoint.id, baseUrl: 'https://changed-winner.example/v1' }],
        } : connection),
      })).catalog;
    }
    const untouchedRaw = structuredClone(raw);
    const untouchedCatalog = structuredClone(catalog);
    let version = 7;
    const initialProviderRevision = changedWinnerEndpoint ? 4 : 3;
    let providerRevision = initialProviderRevision;
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse(raw), rawSettings: raw,
      settingsVersion: version, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
    // Only genuine persistence, feature HTTP, Account HTTP and OS DNS boundaries
    // are controlled; lease acquisition, authorizers, reducers and stores execute.
    vi.spyOn(persistenceBoundary, 'readStoredCredentials').mockResolvedValue(credentials);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({
      features: { teams: { enabled: true, credentialResources: { enabled: true } } }, capabilities: {},
    }), { status: 200 }));
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
        settingsVersion: version, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
      if (path === '/v2/account/settings') return { status: 200, data: { version, content: { t: 'plain', v: raw } } };
      if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      if (path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) return { status: 200,
        data: { status: 'present', revision: providerRevision, content: { t: 'plain', v: catalog } } };
      if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) return { status: 200,
        data: PromptLibraryRowsListResponseV1Schema.parse({ status: 'listed', rows: [] }) };
      if (path === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/configurations`
        || path === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`
        || path === ACP_CATALOG_ROWS_ROUTE_V1 || path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1
        || path === REMOTE_HOST_ROWS_ROUTE_V1 || path === NOTIFICATION_CHANNELS_ROUTE_V1
        || path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1 || path === CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1
        || path.endsWith('/authoring-memory/lastUsedProfile')) return { status: 200, data: { status: 'absent' } };
      if (path.endsWith('/reference-guard')) return { status: 200, data: { status: 'ready', revision: 1 } };
      if (path.endsWith('/profiles/transfer')) return { status: 200, data: { status: 'absent' } };
      if (path === '/v1/account/entity-rows/profiles') return { status: 200, data: { status: 'listed', complete: true,
        rows: [{ id: profileRow.id, revision: profileRow.revision, content: { t: 'plain', v: profileRow.record } },
          ...(miniMaxRecord ? [{ id: miniMaxRecord.id, revision: 1, content: { t: 'plain', v: miniMaxRecord } }] : [])],
        nextCursor: null, diagnostics: [], referenceGuardRevision: 1, transferControl: { status: 'absent' } } };
      if (path.endsWith('/saved-secrets/resources') || path.endsWith('/saved-secrets/resources/materials')) {
        const resources = ['review-source-key', 'review-winner-key'].map(resourceId => ({ resourceId, encryptionMode: 'plain', recipientEnvelope: null,
          storedContent: { t: 'plain', v: { v: 1, name: 'Review credential', kind: 'apiKey', value: 'fixture-private-value' } },
          entry: { ref: formatSharedSavedSecretRefV1(resourceId), source: 'shared_resource', relationship: 'owner',
            ownerAccountId: 'conflict-review-account', name: 'Review credential', kind: 'apiKey', encryptionMode: 'plain',
            revision: 2, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
        }));
        // Listing returns no stored content; only the materials read does.
        return { status: 200, data: { resources: path.endsWith('/materials') ? resources : resources.map(resource => resource.entry) } };
      }
      throw new Error(`Unexpected public conflict confirmation Account read: ${path}`);
    });
    const commits: ReturnType<typeof ProfileProviderConversionMutationV1Schema.parse>[] = [];
    let boundaryFailure: unknown;
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      try {
        const path = new URL(String(url)).pathname;
        if (path !== PROFILE_PROVIDER_CONVERSION_ROUTE_V1) throw new Error(`Unexpected public conflict confirmation write: ${path}`);
        const mutation = ProfileProviderConversionMutationV1Schema.parse(body);
        expect(mutation.expectedSettingsVersion).toBe(version);
        expect(mutation.providerMutation.expectedRevision).toBe(providerRevision);
        if (mutation.nextSettings?.t !== 'plain' || mutation.providerMutation.content?.t !== 'plain') throw new Error('Expected plain Account envelopes');
        raw = mutation.nextSettings.v;
        catalog = ProviderConnectionsCatalogV1Schema.parse(mutation.providerMutation.content.v);
        version += 1;
        providerRevision += 1;
        commits.push(mutation);
        return { status: 200, data: { status: 'updated', settingsVersion: version, providerRevision,
          rows: mutation.mutations.map(row => ({ id: row.id, revision: Number(row.expectedRevision) + 1, content: row.content })),
          referenceGuardRevision: 2 } };
      } catch (error) {
        // Preserve transport-fixture errors rather than mislabeling their mapped
        // migration_outcome_unknown result as a behavioral RED.
        boundaryFailure = error;
        throw error;
      }
    });

    if (discardLegacyModel) {
      expect(currentConflict.kinds).toContain('manual_model');
      const rpc = createLegacyProfileMigrationRpcServices({ credentials, now: () => 20 });
      dnsLookup.mockClear();
      const preview = await rpc.previewProfileMigration({ machineId: 'machine-review', sourceProfileId: 'deepseek' });
      expect(commits).toEqual([]);
      const previewHosts = dnsLookup.mock.calls.map(([hostname]) => hostname);
      dnsLookup.mockClear();
      expect(preview).toMatchObject({ status: 'success', conflict: { candidateFingerprint: currentConflict.candidateFingerprint } });
      if (preview.status !== 'success' || !('conflict' in preview)) throw new Error('Expected the Machine review');
      expect(preview.conflict.candidateFingerprint).not.toEqual(conflict.candidateFingerprint);
      const response = DaemonProviderProfileMigrationConflictConfirmResponseV1Schema.parse(
        await rpc.confirmProfileMigrationConflict({
          machineId: 'machine-review',
          sourceProfileId: 'deepseek',
          expectedCandidateFingerprint: preview.conflict.candidateFingerprint,
          decision: { kind: 'keep_existing', existingConnectionId: winnerId, modelSelection: null },
        }),
      );
      if (boundaryFailure) throw boundaryFailure;
      expect(response).toEqual({ status: 'success', sourceProfileId: 'deepseek', connectionId: winnerId, settingsVersion: 8 });
      expect(commits).toHaveLength(1);
      if (miniMaxWinner) {
        expect(previewHosts).not.toContain('other-preset.example');
        expect(dnsLookup.mock.calls.map(([hostname]) => hostname)).not.toContain('other-preset.example');
      }
      expect(commits[0]?.mutations.map(({ id }) => id)).toEqual(['deepseek']);
      expect(catalog.connections).toEqual(initialSettings.connections);
      expect(catalog.manualModelsByConnectionId[winnerId]).toEqual([existingModel]);
      expect(raw.providerDefaultModelSelectionsByAgentTargetKeyV1).toEqual(existingDefaults);
      expect(catalog.migration?.pendingConflicts ?? []).not.toContainEqual(expect.objectContaining({ sourceProfileId: 'deepseek' }));
      const converted = commits[0]?.mutations.find(row => row.id === 'deepseek')?.content;
      const definition = converted?.t === 'plain' ? ProfileRecordV1Schema.parse(converted.v).definition : null;
      if (definition?.kind !== 'inline') throw new Error('Expected the converted Profile');
      expect(definition.profile.preferredModelSelection).toBeUndefined();
      return;
    }
    const confirmReview = (expectedCandidateFingerprint: string) => confirmLegacyProfileMigrationConflict({ credentials,
      machineId: 'machine-review', migratedAt: 20,
      resolution: { sourceProfileId: 'deepseek', expectedCandidateFingerprint,
        decision: { kind: 'keep_existing', existingConnectionId: winnerId } } }).catch(error => {
          if (boundaryFailure) throw boundaryFailure;
          throw error;
        });
    const confirmation = confirmReview(currentConflict.candidateFingerprint);

    if (staleReview || changedWinnerEndpoint) {
      await expect(confirmation).rejects.toMatchObject({ name: 'ProviderSettingsMigrationError', reason: 'migration_conflict_changed' });
      expect(commits).toEqual([]);
      expect(raw).toEqual(untouchedRaw);
      expect(catalog).toEqual(untouchedCatalog);
      expect(catalog.accountGrants).toEqual([]);
      expect(version).toBe(7);
      expect(providerRevision).toBe(initialProviderRevision);
      return;
    }
    const result = await confirmation;
    expect(result.outcomes).toContainEqual(expect.objectContaining({ sourceProfileId: 'deepseek', kind: 'connection', connectionId: winnerId,
      modelSelection: { ...candidate.selectedModel, providerConnectionId: winnerId } }));
    expect(commits).toHaveLength(1);
    expect(catalog.connections.map(connection => connection.id)).toEqual([winnerId]);
    expect(catalog.secretBindingsByConnectionId).toEqual({ [winnerId]: { account: { [descriptor.credentialBinding.credentialSlotId]: winnerReference } } });
    expect(catalog.manualModelsByConnectionId[winnerId]).toContainEqual(expect.objectContaining({ id: candidate.selectedModel.modelId }));
    expect(catalog.migration?.pendingConflicts ?? []).toEqual([]);
    expect(catalog.accountGrants).toEqual(address === '8.8.8.8' ? [{
      v: 1, connectionId: winnerId, confirmedAt: 20,
      connectionSecurityFingerprint: expect.stringMatching(/^connection-security:v2:/),
    }] : []);
    // Enabling this Profile is not an intent to select a global default model.
    expect(raw.providerDefaultModelSelectionsByAgentTargetKeyV1).toEqual({});
    expect(raw).toMatchObject({ unrelatedPreference: { keep: true } });
    expect(commits[0]?.mutations).toMatchObject([{ id: 'deepseek', expectedRevision: 1, content: { t: 'plain', v: { secretBindings: {} } } }]);
    expect(JSON.stringify(result)).not.toContain('fixture-private-value');
  });
});
